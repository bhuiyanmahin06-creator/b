//! OpenXML (.docx / .xlsx / .pptx) streaming processor using `zip`, `quick-xml`, and `rayon`.
//! Preserves tables, borders, merged cells, headers, footers, margins, and Excel `<f>` formulas.

use crate::bangla_engine::{convert_text, detect_encoding, ConversionMode, ConversionOptions};
use crate::mapping_tables::BANGLA_ANSI_FONTS;
use quick_xml::events::{BytesStart, BytesText, Event};
use quick_xml::reader::Reader;
use quick_xml::writer::Writer;
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::fs::{self, File};
use std::io::{Cursor, Read, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

const KNOWN_ENGLISH_FONTS: &[&str] = &[
    "arial",
    "times new roman",
    "calibri",
    "cambria",
    "segoe ui",
    "verdana",
    "tahoma",
    "helvetica",
    "georgia",
    "consolas",
    "courier new",
    "trebuchet ms",
    "aptos",
];

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchConfig {
    pub direction: String,
    pub target_font: String,
    pub source_size_pt: f32,
    pub target_size_pt: f32,
    pub preserve_tables_formulas: bool,
    pub save_to_backup_folder: bool,
    pub keep_english_intact: bool,
    pub auto_cleaner: bool,
    pub convert_digits: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchReport {
    pub runs_converted: usize,
    pub english_runs_preserved: usize,
    pub formulas_preserved: usize,
    pub tables_preserved: usize,
    pub font_scale_ratio: f32,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchFileResult {
    pub path: String,
    pub status: String,
    pub message: String,
    pub output_path: Option<String>,
    pub output_dir: Option<String>,
    pub report: Option<BatchReport>,
}

fn local_name(raw: &[u8]) -> &[u8] {
    match raw.iter().rposition(|&b| b == b':') {
        Some(pos) => &raw[pos + 1..],
        None => raw,
    }
}

fn is_bangla_ansi_font(font_name: Option<&str>) -> bool {
    let Some(name) = font_name else {
        return false;
    };
    let lower = name.trim().to_ascii_lowercase();
    BANGLA_ANSI_FONTS.iter().any(|f| lower.contains(f))
}

fn is_explicit_english_font(font_name: Option<&str>) -> bool {
    let Some(name) = font_name else {
        return false;
    };
    let lower = name.trim().to_ascii_lowercase();
    KNOWN_ENGLISH_FONTS.contains(&lower.as_str())
}

fn has_bangla_unicode(text: &str) -> bool {
    text.chars().any(|c| matches!(c, '\u{0980}'..='\u{09FF}'))
}

fn conversion_mode(config: &BatchConfig) -> ConversionMode {
    if config.direction == "unicode-to-bijoy" {
        ConversionMode::UnicodeToBijoy
    } else {
        ConversionMode::BijoyToUnicode
    }
}

fn conversion_options(config: &BatchConfig) -> ConversionOptions {
    ConversionOptions {
        keep_english_intact: config.keep_english_intact,
        auto_cleaner: config.auto_cleaner,
        convert_digits: config.convert_digits,
    }
}

fn scale_ratio(config: &BatchConfig) -> f32 {
    if config.source_size_pt > 0.0 {
        config.target_size_pt / config.source_size_pt
    } else {
        1.0
    }
}

fn should_convert_run(font_name: Option<&str>, text: &str, direction: &str) -> bool {
    if text.trim().is_empty() {
        return false;
    }
    if direction == "bijoy-to-unicode" {
        if is_bangla_ansi_font(font_name) {
            return true;
        }
        if is_explicit_english_font(font_name) {
            return false;
        }
        let detected = detect_encoding(text);
        detected == "bijoy" || detected == "mixed"
    } else {
        if is_explicit_english_font(font_name) && !has_bangla_unicode(text) {
            return false;
        }
        has_bangla_unicode(text)
    }
}

fn should_convert_plain_text(text: &str, direction: &str) -> bool {
    if text.trim().is_empty() {
        return false;
    }
    if direction == "bijoy-to-unicode" {
        let detected = detect_encoding(text);
        detected == "bijoy" || detected == "mixed"
    } else {
        has_bangla_unicode(text)
    }
}

fn get_attr_value(e: &BytesStart<'_>, target_local: &[u8]) -> Option<String> {
    for attr in e.attributes().flatten() {
        if local_name(attr.key.as_ref()) == target_local {
            return attr.unescape_value().ok().map(|v| v.into_owned());
        }
    }
    None
}

fn rewrite_start_attrs(
    e: &BytesStart<'_>,
    updates: &[(&[u8], &str)],
    ensure_xml_space_preserve: bool,
) -> BytesStart<'static> {
    let tag_name = String::from_utf8_lossy(e.name().as_ref()).into_owned();
    let mut new_e = BytesStart::new(tag_name);
    let mut has_xml_space = false;

    for attr in e.attributes().flatten() {
        let key_str = String::from_utf8_lossy(attr.key.as_ref()).into_owned();
        let loc = local_name(attr.key.as_ref());
        if key_str == "xml:space" {
            has_xml_space = true;
        }
        if let Some((_, replacement)) = updates.iter().find(|(target, _)| *target == loc) {
            new_e.push_attribute((key_str.as_str(), *replacement));
        } else if let Ok(val) = attr.unescape_value() {
            new_e.push_attribute((key_str.as_str(), val.as_ref()));
        }
    }

    if ensure_xml_space_preserve && !has_xml_space {
        new_e.push_attribute(("xml:space", "preserve"));
    }

    new_e
}

fn scale_xml_size_attr(raw: &str, ratio: f32, min_val: i64) -> Option<String> {
    let val = raw.trim().parse::<f32>().ok()?;
    if val <= 0.0 {
        return None;
    }
    let scaled = (val * ratio).round() as i64;
    Some(scaled.max(min_val).to_string())
}

fn write_events<W: Write>(writer: &mut Writer<W>, events: Vec<Event<'static>>) -> Result<(), String> {
    for ev in events {
        writer.write_event(ev).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Processes a Word OpenXML part (`word/document.xml`, `header*.xml`, `footer*.xml`, etc.).
pub fn process_docx_xml(xml: &str, config: &BatchConfig, ratio: f32) -> Result<(String, BatchReport), String> {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().trim_text(false);
    let mut writer = Writer::new(Cursor::new(Vec::new()));
    let mut buf = Vec::new();
    let mut report = BatchReport {
        font_scale_ratio: (ratio * 1000.0).round() / 1000.0,
        ..BatchReport::default()
    };

    let mut in_run = false;
    let mut run_depth = 0usize;
    let mut run_events: Vec<Event<'static>> = Vec::new();

    loop {
        let ev = reader.read_event_into(&mut buf).map_err(|e| e.to_string())?;
        match ev {
            Event::Eof => break,
            Event::Start(ref e) => {
                let loc = local_name(e.name().as_ref()).to_vec();
                if loc == b"tbl" {
                    report.tables_preserved += 1;
                }
                if loc == b"r" {
                    if !in_run {
                        in_run = true;
                        run_depth = 1;
                        run_events.clear();
                        run_events.push(ev.into_owned());
                    } else {
                        run_depth += 1;
                        run_events.push(ev.into_owned());
                    }
                } else if in_run {
                    run_events.push(ev.into_owned());
                } else {
                    writer.write_event(ev).map_err(|e| e.to_string())?;
                }
            }
            Event::End(ref e) => {
                let loc = local_name(e.name().as_ref()).to_vec();
                if in_run {
                    run_events.push(ev.into_owned());
                    if loc == b"r" {
                        run_depth = run_depth.saturating_sub(1);
                        if run_depth == 0 {
                            in_run = false;
                            let processed =
                                transform_docx_run(&run_events, config, ratio, &mut report);
                            write_events(&mut writer, processed)?;
                            run_events.clear();
                        }
                    }
                } else {
                    writer.write_event(ev).map_err(|e| e.to_string())?;
                }
            }
            other => {
                if in_run {
                    run_events.push(other.into_owned());
                } else {
                    writer.write_event(other).map_err(|e| e.to_string())?;
                }
            }
        }
        buf.clear();
    }

    if !run_events.is_empty() {
        write_events(&mut writer, run_events)?;
    }

    let out = String::from_utf8(writer.into_inner().into_inner()).map_err(|e| e.to_string())?;
    Ok((out, report))
}

fn transform_docx_run(
    events: &[Event<'static>],
    config: &BatchConfig,
    ratio: f32,
    report: &mut BatchReport,
) -> Vec<Event<'static>> {
    let mut font_name: Option<String> = None;
    let mut combined_text = String::new();
    let mut in_t = false;

    for ev in events {
        match ev {
            Event::Start(e) | Event::Empty(e) => {
                let name = e.name();
                let loc = local_name(name.as_ref());
                if loc == b"rFonts" && font_name.is_none() {
                    font_name = get_attr_value(e, b"ascii")
                        .or_else(|| get_attr_value(e, b"hAnsi"))
                        .or_else(|| get_attr_value(e, b"cs"));
                } else if loc == b"t" && matches!(ev, Event::Start(_)) {
                    in_t = true;
                }
            }
            Event::End(e) => {
                if local_name(e.name().as_ref()) == b"t" {
                    in_t = false;
                }
            }
            Event::Text(e) if in_t => {
                if let Ok(text) = e.unescape() {
                    combined_text.push_str(&text);
                }
            }
            _ => {}
        }
    }

    if !should_convert_run(font_name.as_deref(), &combined_text, &config.direction) {
        if !combined_text.trim().is_empty() {
            report.english_runs_preserved += 1;
        }
        return events.to_vec();
    }

    let mode = conversion_mode(config);
    let opts = conversion_options(config);
    let scale_sizes = (ratio - 1.0).abs() > 0.001;
    let mut out = Vec::with_capacity(events.len());
    let mut rewriting_t = false;

    for ev in events {
        match ev {
            Event::Empty(e) => {
                let name = e.name();
                let loc = local_name(name.as_ref());
                if loc == b"rFonts" {
                    let updates = [
                        (&b"ascii"[..], config.target_font.as_str()),
                        (&b"hAnsi"[..], config.target_font.as_str()),
                        (&b"cs"[..], config.target_font.as_str()),
                    ];
                    out.push(Event::Empty(rewrite_start_attrs(e, &updates, false)));
                } else if (loc == b"sz" || loc == b"szCs") && scale_sizes {
                    if let Some(orig) = get_attr_value(e, b"val") {
                        if let Some(scaled) = scale_xml_size_attr(&orig, ratio, 8) {
                            let updates = [(&b"val"[..], scaled.as_str())];
                            out.push(Event::Empty(rewrite_start_attrs(e, &updates, false)));
                            continue;
                        }
                    }
                    out.push(Event::Empty(e.clone()));
                } else {
                    out.push(Event::Empty(e.clone()));
                }
            }
            Event::Start(e) => {
                let name = e.name();
                let loc = local_name(name.as_ref());
                if loc == b"rFonts" {
                    let updates = [
                        (&b"ascii"[..], config.target_font.as_str()),
                        (&b"hAnsi"[..], config.target_font.as_str()),
                        (&b"cs"[..], config.target_font.as_str()),
                    ];
                    out.push(Event::Start(rewrite_start_attrs(e, &updates, false)));
                } else if (loc == b"sz" || loc == b"szCs") && scale_sizes {
                    if let Some(orig) = get_attr_value(e, b"val") {
                        if let Some(scaled) = scale_xml_size_attr(&orig, ratio, 8) {
                            let updates = [(&b"val"[..], scaled.as_str())];
                            out.push(Event::Start(rewrite_start_attrs(e, &updates, false)));
                            continue;
                        }
                    }
                    out.push(Event::Start(e.clone()));
                } else if loc == b"t" {
                    rewriting_t = true;
                    out.push(Event::Start(rewrite_start_attrs(e, &[], true)));
                } else {
                    out.push(Event::Start(e.clone()));
                }
            }
            Event::End(e) => {
                if local_name(e.name().as_ref()) == b"t" {
                    rewriting_t = false;
                }
                out.push(Event::End(e.clone()));
            }
            Event::Text(e) if rewriting_t => {
                let original = e.unescape().map(|v| v.into_owned()).unwrap_or_default();
                let converted = convert_text(&original, mode, &opts).output;
                out.push(Event::Text(BytesText::new(&converted).into_owned()));
            }
            other => out.push(other.clone()),
        }
    }

    report.runs_converted += 1;
    out
}

/// Processes Excel `xl/sharedStrings.xml` (formulas never live in shared strings).
pub fn process_xlsx_shared_strings(
    xml: &str,
    config: &BatchConfig,
    report: &mut BatchReport,
) -> Result<String, String> {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().trim_text(false);
    let mut writer = Writer::new(Cursor::new(Vec::new()));
    let mut buf = Vec::new();
    let mode = conversion_mode(config);
    let opts = conversion_options(config);
    let mut in_si = false;
    let mut in_t = false;

    loop {
        let ev = reader.read_event_into(&mut buf).map_err(|e| e.to_string())?;
        match ev {
            Event::Eof => break,
            Event::Start(ref e) => {
                let name = e.name();
                let loc = local_name(name.as_ref());
                if loc == b"si" {
                    in_si = true;
                } else if in_si && loc == b"t" {
                    in_t = true;
                }
                writer.write_event(ev).map_err(|e| e.to_string())?;
            }
            Event::End(ref e) => {
                let name = e.name();
                let loc = local_name(name.as_ref());
                if loc == b"t" {
                    in_t = false;
                } else if loc == b"si" {
                    in_si = false;
                }
                writer.write_event(ev).map_err(|e| e.to_string())?;
            }
            Event::Text(ref e) if in_si && in_t => {
                let txt = e.unescape().map(|v| v.into_owned()).unwrap_or_default();
                if should_convert_plain_text(&txt, &config.direction) {
                    let converted = convert_text(&txt, mode, &opts).output;
                    writer
                        .write_event(Event::Text(BytesText::new(&converted)))
                        .map_err(|e| e.to_string())?;
                    report.runs_converted += 1;
                } else {
                    if !txt.trim().is_empty() {
                        report.english_runs_preserved += 1;
                    }
                    writer.write_event(ev).map_err(|e| e.to_string())?;
                }
            }
            other => {
                writer.write_event(other).map_err(|e| e.to_string())?;
            }
        }
        buf.clear();
    }

    String::from_utf8(writer.into_inner().into_inner()).map_err(|e| e.to_string())
}

/// Processes Excel `xl/worksheets/sheet*.xml`.
/// NEVER modifies `<f>` formula tags; only counts them and converts `inlineStr` cells.
pub fn process_xlsx_sheet(
    xml: &str,
    config: &BatchConfig,
    report: &mut BatchReport,
) -> Result<String, String> {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().trim_text(false);
    let mut writer = Writer::new(Cursor::new(Vec::new()));
    let mut buf = Vec::new();
    let mode = conversion_mode(config);
    let opts = conversion_options(config);

    let mut in_inline_str_cell = false;
    let mut in_is = false;
    let mut in_t = false;
    let mut in_formula = false;

    loop {
        let ev = reader.read_event_into(&mut buf).map_err(|e| e.to_string())?;
        match ev {
            Event::Eof => break,
            Event::Start(ref e) => {
                let name = e.name();
                let loc = local_name(name.as_ref());
                if loc == b"f" {
                    in_formula = true;
                    report.formulas_preserved += 1;
                } else if loc == b"c" {
                    in_inline_str_cell =
                        get_attr_value(e, b"t").as_deref() == Some("inlineStr");
                } else if in_inline_str_cell && loc == b"is" {
                    in_is = true;
                } else if in_inline_str_cell && in_is && loc == b"t" {
                    in_t = true;
                }
                writer.write_event(ev).map_err(|e| e.to_string())?;
            }
            Event::Empty(ref e) => {
                let name = e.name();
                if local_name(name.as_ref()) == b"f" {
                    report.formulas_preserved += 1;
                }
                writer.write_event(ev).map_err(|e| e.to_string())?;
            }
            Event::End(ref e) => {
                let name = e.name();
                let loc = local_name(name.as_ref());
                if loc == b"f" {
                    in_formula = false;
                } else if loc == b"t" {
                    in_t = false;
                } else if loc == b"is" {
                    in_is = false;
                } else if loc == b"c" {
                    in_inline_str_cell = false;
                }
                writer.write_event(ev).map_err(|e| e.to_string())?;
            }
            Event::Text(ref e) if !in_formula && in_inline_str_cell && in_is && in_t => {
                let txt = e.unescape().map(|v| v.into_owned()).unwrap_or_default();
                if should_convert_plain_text(&txt, &config.direction) {
                    let converted = convert_text(&txt, mode, &opts).output;
                    writer
                        .write_event(Event::Text(BytesText::new(&converted)))
                        .map_err(|e| e.to_string())?;
                    report.runs_converted += 1;
                } else {
                    if !txt.trim().is_empty() {
                        report.english_runs_preserved += 1;
                    }
                    writer.write_event(ev).map_err(|e| e.to_string())?;
                }
            }
            other => {
                writer.write_event(other).map_err(|e| e.to_string())?;
            }
        }
        buf.clear();
    }

    String::from_utf8(writer.into_inner().into_inner()).map_err(|e| e.to_string())
}

/// Processes Excel `xl/styles.xml`, updating Bangla ANSI `<font>` entries and scaling `<sz>`.
pub fn process_xlsx_styles(xml: &str, config: &BatchConfig, ratio: f32) -> Result<String, String> {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().trim_text(false);
    let mut writer = Writer::new(Cursor::new(Vec::new()));
    let mut buf = Vec::new();
    let mut in_font = false;
    let mut font_events: Vec<Event<'static>> = Vec::new();

    loop {
        let ev = reader.read_event_into(&mut buf).map_err(|e| e.to_string())?;
        match ev {
            Event::Eof => break,
            Event::Start(ref e) if local_name(e.name().as_ref()) == b"font" => {
                in_font = true;
                font_events.clear();
                font_events.push(ev.into_owned());
            }
            Event::End(ref e) if in_font && local_name(e.name().as_ref()) == b"font" => {
                font_events.push(ev.into_owned());
                in_font = false;
                let transformed = transform_xlsx_font(&font_events, config, ratio);
                write_events(&mut writer, transformed)?;
                font_events.clear();
            }
            other => {
                if in_font {
                    font_events.push(other.into_owned());
                } else {
                    writer.write_event(other).map_err(|e| e.to_string())?;
                }
            }
        }
        buf.clear();
    }

    if !font_events.is_empty() {
        write_events(&mut writer, font_events)?;
    }

    String::from_utf8(writer.into_inner().into_inner()).map_err(|e| e.to_string())
}

fn transform_xlsx_font(
    events: &[Event<'static>],
    config: &BatchConfig,
    ratio: f32,
) -> Vec<Event<'static>> {
    let mut name_val: Option<String> = None;
    for ev in events {
        if let Event::Empty(e) | Event::Start(e) = ev {
            if local_name(e.name().as_ref()) == b"name" {
                name_val = get_attr_value(e, b"val");
            }
        }
    }

    let is_target = if config.direction == "bijoy-to-unicode" {
        is_bangla_ansi_font(name_val.as_deref())
    } else {
        !is_explicit_english_font(name_val.as_deref())
    };
    if !is_target {
        return events.to_vec();
    }

    let scale_sizes = (ratio - 1.0).abs() > 0.001;
    let mut out = Vec::with_capacity(events.len());
    for ev in events {
        match ev {
            Event::Empty(e) => {
                let name = e.name();
                let loc = local_name(name.as_ref());
                if loc == b"name" {
                    let updates = [(&b"val"[..], config.target_font.as_str())];
                    out.push(Event::Empty(rewrite_start_attrs(e, &updates, false)));
                } else if loc == b"sz" && scale_sizes {
                    if let Some(orig) = get_attr_value(e, b"val") {
                        if let Some(scaled) = scale_xml_size_attr(&orig, ratio, 6) {
                            let updates = [(&b"val"[..], scaled.as_str())];
                            out.push(Event::Empty(rewrite_start_attrs(e, &updates, false)));
                            continue;
                        }
                    }
                    out.push(Event::Empty(e.clone()));
                } else {
                    out.push(Event::Empty(e.clone()));
                }
            }
            other => out.push(other.clone()),
        }
    }
    out
}

/// Processes PowerPoint `ppt/slides/slide*.xml` and `notesSlide*.xml`.
pub fn process_pptx_xml(xml: &str, config: &BatchConfig, ratio: f32) -> Result<(String, BatchReport), String> {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().trim_text(false);
    let mut writer = Writer::new(Cursor::new(Vec::new()));
    let mut buf = Vec::new();
    let mut report = BatchReport {
        font_scale_ratio: (ratio * 1000.0).round() / 1000.0,
        ..BatchReport::default()
    };

    let mut in_run = false;
    let mut run_events: Vec<Event<'static>> = Vec::new();

    loop {
        let ev = reader.read_event_into(&mut buf).map_err(|e| e.to_string())?;
        match ev {
            Event::Eof => break,
            Event::Start(ref e) => {
                let name = e.name();
                let loc = local_name(name.as_ref());
                if loc == b"tbl" {
                    report.tables_preserved += 1;
                }
                if loc == b"r" && !in_run {
                    in_run = true;
                    run_events.clear();
                    run_events.push(ev.into_owned());
                } else if in_run {
                    run_events.push(ev.into_owned());
                } else {
                    writer.write_event(ev).map_err(|e| e.to_string())?;
                }
            }
            Event::End(ref e) if in_run => {
                let is_r_end = local_name(e.name().as_ref()) == b"r";
                run_events.push(ev.into_owned());
                if is_r_end {
                    in_run = false;
                    let processed = transform_pptx_run(&run_events, config, ratio, &mut report);
                    write_events(&mut writer, processed)?;
                    run_events.clear();
                }
            }
            other => {
                if in_run {
                    run_events.push(other.into_owned());
                } else {
                    writer.write_event(other).map_err(|e| e.to_string())?;
                }
            }
        }
        buf.clear();
    }

    if !run_events.is_empty() {
        write_events(&mut writer, run_events)?;
    }

    let out = String::from_utf8(writer.into_inner().into_inner()).map_err(|e| e.to_string())?;
    Ok((out, report))
}

fn transform_pptx_run(
    events: &[Event<'static>],
    config: &BatchConfig,
    ratio: f32,
    report: &mut BatchReport,
) -> Vec<Event<'static>> {
    let mut font_name: Option<String> = None;
    let mut combined_text = String::new();
    let mut in_t = false;

    for ev in events {
        match ev {
            Event::Start(e) | Event::Empty(e) => {
                let name = e.name();
                let loc = local_name(name.as_ref());
                if (loc == b"latin" || loc == b"cs") && font_name.is_none() {
                    font_name = get_attr_value(e, b"typeface");
                } else if loc == b"t" && matches!(ev, Event::Start(_)) {
                    in_t = true;
                }
            }
            Event::End(e) => {
                if local_name(e.name().as_ref()) == b"t" {
                    in_t = false;
                }
            }
            Event::Text(e) if in_t => {
                if let Ok(txt) = e.unescape() {
                    combined_text.push_str(&txt);
                }
            }
            _ => {}
        }
    }

    if !should_convert_run(font_name.as_deref(), &combined_text, &config.direction) {
        if !combined_text.trim().is_empty() {
            report.english_runs_preserved += 1;
        }
        return events.to_vec();
    }

    let mode = conversion_mode(config);
    let opts = conversion_options(config);
    let scale_sizes = (ratio - 1.0).abs() > 0.001;
    let mut out = Vec::with_capacity(events.len());
    let mut rewriting_t = false;

    for ev in events {
        match ev {
            Event::Empty(e) => {
                let name = e.name();
                let loc = local_name(name.as_ref());
                if loc == b"latin" || loc == b"cs" {
                    let updates = [(&b"typeface"[..], config.target_font.as_str())];
                    out.push(Event::Empty(rewrite_start_attrs(e, &updates, false)));
                } else if loc == b"rPr" && scale_sizes {
                    if let Some(orig) = get_attr_value(e, b"sz") {
                        if let Some(scaled) = scale_xml_size_attr(&orig, ratio, 100) {
                            let updates = [(&b"sz"[..], scaled.as_str())];
                            out.push(Event::Empty(rewrite_start_attrs(e, &updates, false)));
                            continue;
                        }
                    }
                    out.push(Event::Empty(e.clone()));
                } else {
                    out.push(Event::Empty(e.clone()));
                }
            }
            Event::Start(e) => {
                let name = e.name();
                let loc = local_name(name.as_ref());
                if loc == b"rPr" && scale_sizes {
                    if let Some(orig) = get_attr_value(e, b"sz") {
                        if let Some(scaled) = scale_xml_size_attr(&orig, ratio, 100) {
                            let updates = [(&b"sz"[..], scaled.as_str())];
                            out.push(Event::Start(rewrite_start_attrs(e, &updates, false)));
                            continue;
                        }
                    }
                    out.push(Event::Start(e.clone()));
                } else if loc == b"t" {
                    rewriting_t = true;
                    out.push(Event::Start(e.clone()));
                } else {
                    out.push(Event::Start(e.clone()));
                }
            }
            Event::End(e) => {
                if local_name(e.name().as_ref()) == b"t" {
                    rewriting_t = false;
                }
                out.push(Event::End(e.clone()));
            }
            Event::Text(e) if rewriting_t => {
                let original = e.unescape().map(|v| v.into_owned()).unwrap_or_default();
                let converted = convert_text(&original, mode, &opts).output;
                out.push(Event::Text(BytesText::new(&converted).into_owned()));
            }
            other => out.push(other.clone()),
        }
    }

    report.runs_converted += 1;
    out
}

fn is_docx_xml_target(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower == "word/document.xml"
        || lower == "word/footnotes.xml"
        || lower == "word/endnotes.xml"
        || (lower.starts_with("word/header") && lower.ends_with(".xml"))
        || (lower.starts_with("word/footer") && lower.ends_with(".xml"))
}

fn is_xlsx_sheet_target(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.starts_with("xl/worksheets/sheet") && lower.ends_with(".xml")
}

fn is_pptx_slide_target(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    (lower.starts_with("ppt/slides/slide") && lower.ends_with(".xml"))
        || (lower.starts_with("ppt/notesslides/notesslide") && lower.ends_with(".xml"))
}

/// Processes an in-memory OpenXML archive (`.docx`, `.xlsx`, or `.pptx`).
pub fn process_office_bytes(
    bytes: &[u8],
    ext: &str,
    config: &BatchConfig,
) -> Result<(Vec<u8>, BatchReport), String> {
    let cursor = Cursor::new(bytes);
    let mut archive = ZipArchive::new(cursor).map_err(|e| format!("Invalid ZIP archive: {e}"))?;
    let mut out_buf = Cursor::new(Vec::new());
    let mut writer = ZipWriter::new(&mut out_buf);
    let ratio = scale_ratio(config);
    let mut report = BatchReport {
        font_scale_ratio: (ratio * 1000.0).round() / 1000.0,
        ..BatchReport::default()
    };

    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    let ext_lower = ext.to_ascii_lowercase();

    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
        let name = entry.name().to_string();

        if entry.is_dir() {
            writer.add_directory(&name, options).map_err(|e| e.to_string())?;
            continue;
        }

        let mut content = Vec::new();
        entry.read_to_end(&mut content).map_err(|e| e.to_string())?;

        let updated_bytes = match ext_lower.as_str() {
            "docx" if is_docx_xml_target(&name) => {
                let xml = String::from_utf8(content).map_err(|e| e.to_string())?;
                let (new_xml, part_report) = process_docx_xml(&xml, config, ratio)?;
                report.runs_converted += part_report.runs_converted;
                report.english_runs_preserved += part_report.english_runs_preserved;
                report.tables_preserved += part_report.tables_preserved;
                new_xml.into_bytes()
            }
            "xlsx" if name.eq_ignore_ascii_case("xl/sharedStrings.xml") => {
                let xml = String::from_utf8(content).map_err(|e| e.to_string())?;
                process_xlsx_shared_strings(&xml, config, &mut report)?.into_bytes()
            }
            "xlsx" if is_xlsx_sheet_target(&name) => {
                let xml = String::from_utf8(content).map_err(|e| e.to_string())?;
                process_xlsx_sheet(&xml, config, &mut report)?.into_bytes()
            }
            "xlsx" if name.eq_ignore_ascii_case("xl/styles.xml") => {
                let xml = String::from_utf8(content).map_err(|e| e.to_string())?;
                process_xlsx_styles(&xml, config, ratio)?.into_bytes()
            }
            "pptx" if is_pptx_slide_target(&name) => {
                let xml = String::from_utf8(content).map_err(|e| e.to_string())?;
                let (new_xml, part_report) = process_pptx_xml(&xml, config, ratio)?;
                report.runs_converted += part_report.runs_converted;
                report.english_runs_preserved += part_report.english_runs_preserved;
                report.tables_preserved += part_report.tables_preserved;
                new_xml.into_bytes()
            }
            _ => content,
        };

        writer.start_file(&name, options).map_err(|e| e.to_string())?;
        writer.write_all(&updated_bytes).map_err(|e| e.to_string())?;
    }

    writer.finish().map_err(|e| e.to_string())?;
    Ok((out_buf.into_inner(), report))
}

/// Pure-Rust UTC timestamp formatter (`YYYY-MM-DD_HH-MM-SS`) without external datetime crates.
fn format_utc_timestamp() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let days = (secs / 86_400) as i64;
    let time_of_day = secs % 86_400;
    let hour = time_of_day / 3_600;
    let minute = (time_of_day % 3_600) / 60;
    let second = time_of_day % 60;

    // Civil date from days since Unix epoch (Howard Hinnant's algorithm)
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };

    format!("{year:04}-{m:02}-{d:02}_{hour:02}-{minute:02}-{second:02}")
}

fn process_single_file(path_str: &str, config: &BatchConfig, timestamp: &str) -> BatchFileResult {
    let src_path = Path::new(path_str);
    if !src_path.exists() {
        return BatchFileResult {
            path: path_str.to_string(),
            status: "error".to_string(),
            message: "File not found".to_string(),
            output_path: None,
            output_dir: None,
            report: None,
        };
    }

    let ext = src_path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();

    if !matches!(ext.as_str(), "docx" | "xlsx" | "pptx") {
        return BatchFileResult {
            path: path_str.to_string(),
            status: "error".to_string(),
            message: format!("Unsupported file type: .{ext}"),
            output_path: None,
            output_dir: None,
            report: None,
        };
    }

    let input_bytes = match fs::read(src_path) {
        Ok(b) => b,
        Err(e) => {
            return BatchFileResult {
                path: path_str.to_string(),
                status: "error".to_string(),
                message: format!("Failed to read file: {e}"),
                output_path: None,
                output_dir: None,
                report: None,
            };
        }
    };

    let (converted_bytes, report) = match process_office_bytes(&input_bytes, &ext, config) {
        Ok(res) => res,
        Err(e) => {
            return BatchFileResult {
                path: path_str.to_string(),
                status: "error".to_string(),
                message: e,
                output_path: None,
                output_dir: None,
                report: None,
            };
        }
    };

    let parent = src_path.parent().unwrap_or_else(|| Path::new("."));
    let out_dir: PathBuf = parent.join("Converted_Output").join(timestamp);
    if let Err(e) = fs::create_dir_all(&out_dir) {
        return BatchFileResult {
            path: path_str.to_string(),
            status: "error".to_string(),
            message: format!("Failed to create Converted_Output directory: {e}"),
            output_path: None,
            output_dir: None,
            report: None,
        };
    }

    let stem = src_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("converted");
    let suffix = if config.direction == "unicode-to-bijoy" {
        "Bijoy"
    } else {
        "Unicode"
    };
    let out_path = out_dir.join(format!("{stem}_{suffix}.{ext}"));

    if let Err(e) = File::create(&out_path).and_then(|mut f| f.write_all(&converted_bytes)) {
        return BatchFileResult {
            path: path_str.to_string(),
            status: "error".to_string(),
            message: format!("Failed to write converted file: {e}"),
            output_path: None,
            output_dir: None,
            report: None,
        };
    }

    BatchFileResult {
        path: path_str.to_string(),
        status: "done".to_string(),
        message: format!("Converted {} runs successfully", report.runs_converted),
        output_path: Some(out_path.to_string_lossy().into_owned()),
        output_dir: Some(out_dir.to_string_lossy().into_owned()),
        report: Some(report),
    }
}

/// Processes a batch of `.docx`, `.xlsx`, and `.pptx` files concurrently via `rayon`,
/// saving converted copies into a timestamped `Converted_Output/` subfolder.
pub fn process_batch(paths: &[String], config: &BatchConfig) -> Vec<BatchFileResult> {
    let timestamp = format_utc_timestamp();
    paths
        .par_iter()
        .map(|p| process_single_file(p, config, &timestamp))
        .collect()
}

/// Opens the target folder using the host OS file manager.
pub fn open_folder(path: &str) -> Result<(), String> {
    #[cfg(windows)]
    {
        std::process::Command::new("explorer")
            .arg(path)
            .spawn()
            .map_err(|e| e.to_string())?;
        return Ok(());
    }

    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(path)
            .spawn()
            .map_err(|e| e.to_string())?;
        return Ok(());
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(path)
            .spawn()
            .map_err(|e| e.to_string())?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn default_config() -> BatchConfig {
        BatchConfig {
            direction: "bijoy-to-unicode".to_string(),
            target_font: "Nikosh".to_string(),
            source_size_pt: 14.0,
            target_size_pt: 12.0,
            preserve_tables_formulas: true,
            save_to_backup_folder: true,
            keep_english_intact: true,
            auto_cleaner: true,
            convert_digits: false,
        }
    }

    fn build_zip(entries: &[(&str, &str)]) -> Vec<u8> {
        let mut cursor = Cursor::new(Vec::new());
        {
            let mut writer = ZipWriter::new(&mut cursor);
            let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
            for (name, body) in entries {
                writer.start_file(*name, opts).expect("start_file");
                writer.write_all(body.as_bytes()).expect("write_all");
            }
            writer.finish().expect("finish");
        }
        cursor.into_inner()
    }

    fn read_zip_entry(bytes: &[u8], name: &str) -> String {
        let mut archive = ZipArchive::new(Cursor::new(bytes)).expect("open zip");
        let mut file = archive.by_name(name).expect("entry exists");
        let mut out = String::new();
        file.read_to_string(&mut out).expect("read entry");
        out
    }

    #[test]
    fn docx_preserves_tables_arial_and_scales_font_size() {
        let doc_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p>
      <w:r>
        <w:rPr><w:rFonts w:ascii="SutonnyMJ" w:hAnsi="SutonnyMJ" w:cs="SutonnyMJ"/><w:sz w:val="28"/><w:szCs w:val="28"/></w:rPr>
        <w:t>MYcÖRvZšÎx evsjv‡`k miKvi</w:t>
      </w:r>
    </w:p>
    <w:p>
      <w:r>
        <w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="22"/></w:rPr>
        <w:t>Ref: GOV/2026/BD-104</w:t>
      </w:r>
    </w:p>
    <w:tbl>
      <w:tr>
        <w:tc><w:p><w:r><w:rPr><w:rFonts w:ascii="SutonnyMJ" w:hAnsi="SutonnyMJ"/><w:sz w:val="28"/></w:rPr><w:t>wk¶v gšÎYvjq</w:t></w:r></w:p></w:tc>
      </w:tr>
    </w:tbl>
  </w:body>
</w:document>"#;
        let header_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:p><w:r><w:rPr><w:rFonts w:ascii="SutonnyMJ" w:hAnsi="SutonnyMJ"/><w:sz w:val="28"/></w:rPr><w:t>evsjv‡`k</w:t></w:r></w:p>
</w:hdr>"#;

        let input_zip = build_zip(&[
            ("word/document.xml", doc_xml),
            ("word/header1.xml", header_xml),
        ]);
        let (out_zip, report) =
            process_office_bytes(&input_zip, "docx", &default_config()).expect("process docx");

        let out_doc = read_zip_entry(&out_zip, "word/document.xml");
        let out_hdr = read_zip_entry(&out_zip, "word/header1.xml");

        assert!(out_doc.contains("গণপ্রজাতন্ত্রী বাংলাদেশ সরকার"));
        assert!(out_doc.contains("শিক্ষা মন্ত্রণালয়"));
        assert!(out_hdr.contains("বাংলাদেশ"));
        assert!(out_doc.contains("Ref: GOV/2026/BD-104"));
        assert!(out_doc.contains(r#"w:ascii="Arial""#));
        assert!(out_doc.contains(r#"w:ascii="Nikosh""#));
        assert!(out_doc.contains(r#"w:val="24""#)); // 28 * (12/14) = 24
        assert!(out_doc.contains("<w:tbl>") && out_doc.contains("</w:tbl>"));
        assert_eq!(report.tables_preserved, 1);
        assert!(report.runs_converted >= 3);
        assert!(report.english_runs_preserved >= 1);
    }

    #[test]
    fn xlsx_converts_strings_and_preserves_sum_formula() {
        let shared = r#"<?xml version="1.0" encoding="UTF-8"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="2" uniqueCount="2">
  <si><t>gv‡mi e¨q</t></si>
  <si><t>Total USD</t></si>
</sst>"#;
        let styles = r#"<?xml version="1.0" encoding="UTF-8"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="2">
    <font><sz val="14"/><name val="SutonnyMJ"/></font>
    <font><sz val="11"/><name val="Arial"/></font>
  </fonts>
</styleSheet>"#;
        let sheet1 = r#"<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><v>1500</v></c></row>
    <row r="2"><c r="A2" t="inlineStr"><is><t>evsjv‡`k</t></is></c><c r="B2"><f>SUM(B1:B1)</f><v>1500</v></c></row>
  </sheetData>
</worksheet>"#;

        let input_zip = build_zip(&[
            ("xl/sharedStrings.xml", shared),
            ("xl/styles.xml", styles),
            ("xl/worksheets/sheet1.xml", sheet1),
        ]);
        let (out_zip, report) =
            process_office_bytes(&input_zip, "xlsx", &default_config()).expect("process xlsx");

        let out_shared = read_zip_entry(&out_zip, "xl/sharedStrings.xml");
        let out_styles = read_zip_entry(&out_zip, "xl/styles.xml");
        let out_sheet = read_zip_entry(&out_zip, "xl/worksheets/sheet1.xml");

        assert!(out_shared.contains("মাসের ব্যয়"));
        assert!(out_shared.contains("Total USD"));
        assert!(out_sheet.contains("বাংলাদেশ"));
        assert!(out_sheet.contains("<f>SUM(B1:B1)</f>"));
        assert!(out_styles.contains(r#"name val="Nikosh""#));
        assert!(out_styles.contains(r#"sz val="12""#));
        assert!(out_styles.contains(r#"name val="Arial""#));
        assert!(out_styles.contains(r#"sz val="11""#));
        assert_eq!(report.formulas_preserved, 1);
    }

    #[test]
    fn pptx_converts_bangla_run_and_preserves_calibri_and_table() {
        let slide = r#"<?xml version="1.0" encoding="UTF-8"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld><p:spTree>
    <a:tbl>
      <a:tr><a:tc><a:txBody><a:p>
        <a:r><a:rPr sz="1400"><a:latin typeface="SutonnyMJ"/></a:rPr><a:t>evsjv‡`k</a:t></a:r>
        <a:r><a:rPr sz="1100"><a:latin typeface="Calibri"/></a:rPr><a:t>English Slide</a:t></a:r>
      </a:p></a:txBody></a:tc></a:tr>
    </a:tbl>
  </p:spTree></p:cSld>
</p:sld>"#;

        let input_zip = build_zip(&[("ppt/slides/slide1.xml", slide)]);
        let (out_zip, report) =
            process_office_bytes(&input_zip, "pptx", &default_config()).expect("process pptx");
        let out_slide = read_zip_entry(&out_zip, "ppt/slides/slide1.xml");

        assert!(out_slide.contains("বাংলাদেশ"));
        assert!(out_slide.contains("English Slide"));
        assert!(out_slide.contains(r#"typeface="Nikosh""#));
        assert!(out_slide.contains(r#"typeface="Calibri""#));
        assert!(out_slide.contains(r#"sz="1200""#));
        assert_eq!(report.tables_preserved, 1);
    }

    #[test]
    fn batch_writes_to_converted_output_without_overwriting_original() {
        let tmp_dir = std::env::temp_dir().join(format!(
            "lipifix_batch_test_{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .expect("time")
                .as_nanos()
        ));
        fs::create_dir_all(&tmp_dir).expect("create tmp");

        let src_file = tmp_dir.join("notice.docx");
        let doc_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body><w:p><w:r><w:rPr><w:rFonts w:ascii="SutonnyMJ"/></w:rPr><w:t>evsjv‡`k</w:t></w:r></w:p></w:body>
</w:document>"#;
        let orig_bytes = build_zip(&[("word/document.xml", doc_xml)]);
        fs::write(&src_file, &orig_bytes).expect("write src");

        let results = process_batch(
            &[src_file.to_string_lossy().into_owned()],
            &default_config(),
        );
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].status, "done");

        let out_path_str = results[0].output_path.as_deref().expect("output_path");
        assert!(out_path_str.contains("Converted_Output"));
        assert_eq!(fs::read(&src_file).expect("read orig"), orig_bytes);
        assert!(Path::new(out_path_str).exists());

        let _ = fs::remove_dir_all(&tmp_dir);
    }
}
