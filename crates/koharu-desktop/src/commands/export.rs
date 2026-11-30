//! Export: every page, or some of them, as PNG, JPEG, WebP, or PSD files in a
//! folder, as a CBZ of images, or as a PDF.

use std::{collections::HashSet, io::Write as _, path::Path, sync::Arc};

use anyhow::{Context as _, anyhow, ensure};
use fs_err::File;
use image::{
    DynamicImage, Rgba, RgbaImage,
    codecs::{
        jpeg::JpegEncoder,
        png::{CompressionType, FilterType, PngEncoder},
    },
    imageops,
};
use koharu_psd::Labels;
use koharu_scene::PageId;
use krilla::{Document, geom::Size, image::Image, page::PageSettings};
use serde::Deserialize;
use specta::Type;
use tauri::{State, Window};
use tauri_runtime_cef::CefRuntime;

use super::{Result, import::PDF_SCALE};
use crate::app::App;

/// What the pages go out as: a folder of images or of PSDs, a CBZ of
/// images, or a PDF.
#[derive(Clone, Debug, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ExportFormat {
    Images(ImageFormat),
    /// With the names of the layers the scene names nothing, in the
    /// interface's language.
    Psd(Labels),
    Cbz(ImageFormat),
    Pdf,
}

/// How a flattened page is written: PNG's without loss, JPEG's and WebP's at
/// a quality from 1 to 100.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ImageFormat {
    Png,
    Jpeg { quality: u8 },
    Webp { quality: u8 },
}

impl ImageFormat {
    fn extension(self) -> &'static str {
        match self {
            Self::Png => "png",
            Self::Jpeg { .. } => "jpg",
            Self::Webp { .. } => "webp",
        }
    }

    fn encode(self, image: RgbaImage) -> anyhow::Result<Vec<u8>> {
        let mut bytes = Vec::new();
        match self {
            // The png crate's own default compression: image's, the fastest,
            // leaves a page in near-grays twice the size.
            Self::Png => {
                let encoder = PngEncoder::new_with_quality(
                    &mut bytes,
                    CompressionType::Default,
                    FilterType::Adaptive,
                );
                if image.pixels().all(|pixel| pixel[3] == u8::MAX) {
                    opaque(image).write_with_encoder(encoder)?
                } else {
                    image.write_with_encoder(encoder)?
                }
            }
            // JPEG has no transparency, so the page is drawn over white, as
            // Photoshop's JPEG export does. Overlay's rounding can leave that
            // white's alpha at 254.
            Self::Jpeg { quality } => {
                let mut white =
                    RgbaImage::from_pixel(image.width(), image.height(), Rgba([255; 4]));
                imageops::overlay(&mut white, &image, 0, 0);
                opaque(white)
                    .write_with_encoder(JpegEncoder::new_with_quality(&mut bytes, quality))?
            }
            // libwebp leaves out the alpha of a page with no transparency.
            Self::Webp { quality } => {
                let (width, height) = image.dimensions();
                // libwebp's `WEBP_MAX_DIMENSION`.
                ensure!(
                    width.max(height) <= 16383,
                    "a WebP image is at most 16383 pixels a side, and the page is {width}×{height}"
                );
                bytes = webp::Encoder::from_rgba(image.as_raw(), width, height)
                    .encode_simple(false, quality.into())
                    .map_err(|error| anyhow!("libwebp failed with {error:?}"))?
                    .to_vec();
            }
        }
        Ok(bytes)
    }
}

/// An opaque `image`, its alpha dropped unread, in the fewest channels that
/// hold it exactly: gray when every pixel is a gray, RGB otherwise.
fn opaque(image: RgbaImage) -> DynamicImage {
    let gray = image.pixels().all(|Rgba([r, g, b, _])| r == g && g == b);
    let image = DynamicImage::ImageRgba8(image);
    if gray {
        DynamicImage::ImageLuma8(image.to_luma8())
    } else {
        DynamicImage::ImageRgb8(image.to_rgb8())
    }
}

/// Picks where the open project's pages go, and writes them there: `pages`
/// alone, or every page when it's `None`, in the project's order.
#[tauri::command]
#[specta::specta]
pub async fn export(
    app: State<'_, Arc<App>>,
    window: Window<CefRuntime>,
    pages: Option<Vec<PageId>>,
    format: ExportFormat,
) -> Result<()> {
    let name = app
        .project
        .lock()
        .as_ref()
        .map(|project| project.name.clone())
        .context("no project is open")?;
    let dialog = rfd::AsyncFileDialog::new().set_parent(&window);
    let extension = match format {
        ExportFormat::Images(_) | ExportFormat::Psd(_) => None,
        ExportFormat::Cbz(_) => Some("cbz"),
        ExportFormat::Pdf => Some("pdf"),
    };
    let destination = match extension {
        None => dialog.pick_folder().await,
        Some(extension) => {
            dialog
                .set_file_name(format!("{name}.{extension}"))
                .add_filter(extension.to_uppercase(), &[extension])
                .save_file()
                .await
        }
    };
    let Some(destination) = destination.map(|picked| picked.path().to_owned()) else {
        return Ok(());
    };
    let app = Arc::clone(&app);
    Ok(
        tokio::task::spawn_blocking(move || write(&app, pages.as_deref(), format, &destination))
            .await??,
    )
}

/// Writes `pages` alone, or every page when it's `None`, each under the name
/// `stems` gives it among all the project's pages, so a page exported alone
/// keeps the name a whole export gives it.
fn write(
    app: &App,
    only: Option<&[PageId]>,
    format: ExportFormat,
    destination: &Path,
) -> anyhow::Result<()> {
    let session = app.session()?;
    let order: Vec<(PageId, String)> = session
        .lock()
        .project()
        .pages()
        .map(|page| (page.id, page.name.clone()))
        .collect();
    let names: Vec<&str> = order.iter().map(|(_, name)| name.as_str()).collect();
    let stems = stems(&names, matches!(format, ExportFormat::Cbz(_)));
    // A page keeps its file name in the project whichever pages go with it,
    // so one exported again replaces its own file.
    let pages = order
        .iter()
        .zip(stems)
        .filter(|((page, _), _)| only.is_none_or(|only| only.contains(page)))
        .map(|((page, _), stem)| (stem, *page));
    let draw = |page| -> anyhow::Result<RgbaImage> {
        let frame = app.renderer.render(&session.lock(), page)?;
        Ok(frame.rasterize()?.image)
    };
    match format {
        ExportFormat::Images(format) => {
            for (stem, page) in pages {
                fs_err::write(
                    destination.join(format!("{stem}.{}", format.extension())),
                    format.encode(draw(page)?)?,
                )?;
            }
        }
        ExportFormat::Psd(labels) => {
            for (stem, page) in pages {
                let psd = koharu_psd::export(&session.lock(), &app.renderer, page, &labels)?;
                fs_err::write(destination.join(format!("{stem}.psd")), psd)?;
            }
        }
        ExportFormat::Cbz(format) => {
            let mut archive = ::zip::ZipWriter::new(File::create(destination)?);
            // Already-compressed images gain nothing from deflate.
            let options = ::zip::write::SimpleFileOptions::default()
                .compression_method(::zip::CompressionMethod::Stored);
            for (stem, page) in pages {
                archive.start_file(format!("{stem}.{}", format.extension()), options)?;
                archive.write_all(&format.encode(draw(page)?)?)?;
            }
            archive.finish()?;
        }
        ExportFormat::Pdf => {
            let mut document = Document::new();
            for (_, page) in pages {
                let image = draw(page)?;
                let (width, height) = image.dimensions();
                // Import's own scale, so a page read back keeps its pixels.
                let size = Size::from_wh(width as f32 / PDF_SCALE, height as f32 / PDF_SCALE)
                    .context("a page has no pixels")?;
                document
                    .start_page_with(PageSettings::new(size))
                    .surface()
                    .draw_image(Image::from_rgba8(image.into_raw(), width, height), size);
            }
            fs_err::write(destination, document.finish()?)?;
        }
    }
    Ok(())
}

/// Each page's file name without its extension: the name of the file it was
/// made from, as `cover`, in characters every filesystem takes, or its number
/// when it has none. A CBZ's names start with the number, `0001_cover`, as a
/// reader orders its pages by name. A name already taken, ignoring case as
/// Windows does, gets ` (2)`, ` (3)`, and so on, as Explorer's copies do.
fn stems(names: &[&str], numbered: bool) -> Vec<String> {
    let digits = names.len().to_string().len().max(4);
    let mut taken = HashSet::new();
    names
        .iter()
        .enumerate()
        .map(|(index, name)| {
            let number = index + 1;
            let name = name
                .trim()
                .trim_end_matches(|character: char| character == '.' || character.is_whitespace());
            let name = name
                .rsplit_once('.')
                .map_or(name, |(stem, _)| stem)
                .replace(['<', '>', ':', '"', '/', '\\', '|', '?', '*'], "_");
            let stem = match (name.is_empty(), numbered) {
                (true, _) => format!("{number:0digits$}"),
                (false, true) => format!("{number:0digits$}_{name}"),
                (false, false) => name,
            };
            (1..)
                .map(|copy| match copy {
                    1 => stem.clone(),
                    _ => format!("{stem} ({copy})"),
                })
                .find(|candidate| taken.insert(candidate.to_lowercase()))
                .expect("some copy number is free")
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::stems;

    #[test]
    fn a_page_is_exported_under_its_files_name() {
        let pages = &["cover.png", "chap 1 p3.jpeg", "a:b?.webp", ""];
        assert_eq!(stems(pages, false), ["cover", "chap 1 p3", "a_b_", "0004"]);
    }

    #[test]
    fn a_cbz_numbers_its_pages_for_a_readers_order() {
        let pages = &["cover.png", ""];
        assert_eq!(stems(pages, true), ["0001_cover", "0002"]);
    }

    #[test]
    fn a_name_taken_already_gets_a_copy_number() {
        let pages = &["page.png", "Page.jpg", "page.webp", "page (2).png"];
        assert_eq!(
            stems(pages, false),
            ["page", "Page (2)", "page (3)", "page (2) (2)"]
        );
    }
}
