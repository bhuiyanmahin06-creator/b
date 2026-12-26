//! Core bidirectional Bijoy (ANSI / SutonnyMJ) <-> Bangla Unicode transliteration engine,
//! smart language isolator, post-conversion cleaner, Mojibake recovery, and digit converter.

use crate::mapping_tables::{
    bijoy_post_vowel, bijoy_pre_vowel, bijoy_single_to_unicode, bn_to_en_digit,
    cp1252_char_to_byte, en_to_bn_digit, unicode_single_to_bijoy,
    unicode_to_bijoy_post_vowel, unicode_to_bijoy_pre_vowel, BIJOY_TO_UNICODE_MULTI,
    UNICODE_TO_BIJOY_CONJUNCTS,
};
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::sync::OnceLock;

const PRE_VOWEL_MARKER: char = '\u{E000}';
const REPH_MARKER: char = '\u{E001}';

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum ConversionMode {
    BijoyToUnicode,
    UnicodeToBijoy,
    AutoDetect,
    RepairMojibake,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConversionOptions {
    pub keep_english_intact: bool,
    pub auto_cleaner: bool,
    pub convert_digits: bool,
}

impl Default for ConversionOptions {
    fn default() -> Self {
        Self {
            keep_english_intact: true,
            auto_cleaner: true,
            convert_digits: false,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConversionStats {
    pub chars_processed: usize,
    pub english_tokens_preserved: usize,
    pub cleanups_applied: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConversionResult {
    pub output: String,
    pub detected_mode: String,
    pub stats: ConversionStats,
}

fn is_bangla_unicode(ch: char) -> bool {
    matches!(ch, '\u{0980}'..='\u{09FF}' | '\u{0964}' | '\u{0965}')
}

fn is_bangla_consonant(ch: char) -> bool {
    matches!(
        ch,
        'ক' | 'খ' | 'গ' | 'ঘ' | 'ঙ' | 'চ' | 'ছ' | 'জ' | 'ঝ' | 'ঞ'
            | 'ট' | 'ঠ' | 'ড' | 'ঢ' | 'ণ' | 'ত' | 'থ' | 'দ' | 'ধ' | 'ন'
            | 'প' | 'ফ' | 'ব' | 'ভ' | 'ম' | 'য' | 'র' | 'ল' | 'শ' | 'ষ'
            | 'স' | 'হ' | 'ড়' | 'ঢ়' | 'য়'
    )
}

fn is_bangla_vowel_sign(ch: char) -> bool {
    matches!(
        ch,
        'া' | 'ি' | 'ী' | 'ু' | 'ূ' | 'ৃ' | 'ে' | 'ৈ' | 'ো' | 'ৌ' | 'ং' | 'ঃ' | 'ঁ'
    )
}

fn is_bijoy_high_signal(ch: char) -> bool {
    matches!(
        ch,
        '‡' | '†' | 'ˆ' | '‰' | 'Š' | '©' | '«' | 'ª' | '¨' | '¶' | 'ÿ'
            | 'Á' | 'À' | 'ò' | 'þ' | 'Ë' | 'Ä' | '½' | '¼' | 'Â' | 'Ê'
            | 'È' | 'É' | 'Î' | '³' | 'µ' | '¸' | 'ï' | 'û' | 'ü' | 'ý'
            | 'ô' | 'ó' | '÷' | 'ø' | 'ù' | 'ú' | 'š' | '›' | '¯' | '®'
            | '¤' | '¡' | '^' | '¥' | '¬' | 'œ' | '§' | '‹' | '’' | 'Í'
            | '¢' | '£' | 'Ö' | '×' | 'Ô' | 'Õ' | 'Ò' | 'Ó' | '„' | '…'
            | '‚' | 'ƒ' | '~'
    )
}

fn url_email_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(https?://[^\s]+|www\.[^\s]+|[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})")
            .expect("valid URL/email regex")
    })
}

fn ascii_word_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"\b[A-Za-z][A-Za-z0-9._/-]*\b").expect("valid ASCII word regex")
    })
}

fn mojibake_hint_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"à¦|à§|ÃƒÂ|Ã Â|â€").expect("valid mojibake hint regex")
    })
}

fn mojibake_span_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?:à[¦§][\x{0080}-\x{00FF}\u{0152}-\u{2122}]?)+")
            .expect("valid mojibake span regex")
    })
}

fn bijoy_common_word_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"\b(Avwg|evsjv|Avgvi|K‡i|n‡q|Avgiv|evsjv‡`k|miKvi)\b")
            .expect("valid bijoy common word regex")
    })
}

fn visarga_colon_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"([\u{0980}-\u{09FF}]):([\u{0980}-\u{09FF}])")
            .expect("valid visarga colon regex")
    })
}

fn space_before_kar_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"([^\S\r\n]+)([ািীুূৃেৈোৌংঃঁ])")
            .expect("valid space before kar regex")
    })
}

fn space_before_visarga_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"([\u{0980}-\u{09FF}])[^\S\r\n]+ঃ")
            .expect("valid space before visarga regex")
    })
}

fn multi_space_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"[^\S\r\n]{2,}").expect("valid multi-space regex"))
}

/// Detects whether text is likely Bijoy ANSI, Bangla Unicode, Mojibake, mixed, or ASCII.
pub fn detect_encoding(text: &str) -> &'static str {
    if text.trim().is_empty() {
        return "ascii";
    }
    if mojibake_hint_regex().is_match(text) {
        return "mojibake";
    }

    let mut bangla_unicode_count = 0usize;
    let mut bijoy_high_signal_count = 0usize;
    let mut bijoy_ascii_hint_count = 0usize;

    for ch in text.chars() {
        if is_bangla_unicode(ch) {
            bangla_unicode_count += 1;
        } else if is_bijoy_high_signal(ch) {
            bijoy_high_signal_count += 1;
        } else if "AvwgKLMNOPQRSTUVXYZ_`abcdefghijklmnoqrstuvxyz|".contains(ch) {
            bijoy_ascii_hint_count += 1;
        }
    }

    if bangla_unicode_count > 0 && bijoy_high_signal_count > 0 {
        return "mixed";
    }
    if bangla_unicode_count > 0 {
        return "unicode";
    }
    if bijoy_high_signal_count > 0
        || bijoy_common_word_regex().is_match(text)
        || (bijoy_ascii_hint_count > 3
            && text.chars().any(|ch| matches!(ch, '|' | '_' | '`' | '^' | '~')))
    {
        return "bijoy";
    }
    "ascii"
}

fn decode_cp1252_segment(segment: &str) -> Option<String> {
    let mut bytes = Vec::with_capacity(segment.len());
    for ch in segment.chars() {
        match cp1252_char_to_byte(ch) {
            Some(b) => bytes.push(b),
            None => return None,
        }
    }
    String::from_utf8(bytes).ok()
}

/// Recovers UTF-8 Bangla text that was misinterpreted as Windows-1252 / Latin-1.
/// Supports up to 3 decoding passes for double/triple-encoded Mojibake strings,
/// plus segment-level recovery when garbled spans are mixed with clean text.
pub fn repair_mojibake_raw(input: &str) -> (String, usize) {
    if input.is_empty() {
        return (String::new(), 0);
    }

    let mut current = input.to_string();
    let mut fixes = 0usize;

    for _ in 0..3 {
        if !mojibake_hint_regex().is_match(&current) {
            break;
        }

        if let Some(decoded) = decode_cp1252_segment(&current) {
            if decoded != current {
                current = decoded;
                fixes += 1;
                continue;
            }
        }

        // Segment-by-segment recovery for mixed clean + garbled strings
        let mut changed = false;
        let replaced = mojibake_span_regex().replace_all(&current, |caps: &regex::Captures| {
            let seg = &caps[0];
            if let Some(decoded) = decode_cp1252_segment(seg) {
                if decoded != seg {
                    changed = true;
                    return decoded;
                }
            }
            seg.to_string()
        });

        if changed {
            current = replaced.into_owned();
            fixes += 1;
        } else {
            break;
        }
    }

    (current, fixes)
}

/// Post-conversion Bangla Unicode cleaner:
/// - Composes broken nuktas (য+়->য়, ড+়->ড়, ঢ+়->ঢ়)
/// - Composes split two-part vowel signs (ে+া->ো, ে+ৗ->ৌ)
/// - Collapses duplicate consecutive vowel signs and duplicate hasanta
/// - Fixes stray spaces before kar/visarga signs
/// - Fixes Visarga vs Colon confusion inside Bangla words
/// - Collapses multiple horizontal spaces while preserving newlines
pub fn clean_bangla_unicode(input: &str) -> (String, usize) {
    let mut out = input.to_string();
    let mut fixes = 0usize;

    // 1. Broken Nuktas
    for (broken, fixed) in [("য\u{09BC}", "য়"), ("ড\u{09BC}", "ড়"), ("ঢ\u{09BC}", "ঢ়")] {
        if out.contains(broken) {
            out = out.replace(broken, fixed);
            fixes += 1;
        }
    }

    // 2. Decomposed two-part vowel signs
    for (split_v, composed) in [("ো", "ো"), ("ৌ", "ৌ")] {
        if out.contains(split_v) {
            out = out.replace(split_v, composed);
            fixes += 1;
        }
    }

    // 3. Duplicate consecutive vowel signs & duplicate hasanta (no regex backreferences needed)
    let mut deduped = String::with_capacity(out.len());
    let mut prev: Option<char> = None;
    let mut dedupe_hit = false;
    for ch in out.chars() {
        if Some(ch) == prev && (is_bangla_vowel_sign(ch) || ch == '্') {
            dedupe_hit = true;
            continue;
        }
        deduped.push(ch);
        prev = Some(ch);
    }
    if dedupe_hit {
        out = deduped;
        fixes += 1;
    }

    // 4. Stray spaces before vowel signs (e.g., "ক া" -> "কা")
    let after_kar = space_before_kar_regex().replace_all(&out, "$2");
    if after_kar != out {
        out = after_kar.into_owned();
        fixes += 1;
    }

    // 5. Visarga vs Colon confusion inside Bangla words (e.g., "দু:খ" -> "দুঃখ")
    let after_colon = visarga_colon_regex().replace_all(&out, "$1ঃ$2");
    if after_colon != out {
        out = after_colon.into_owned();
        fixes += 1;
    }
    let after_visarga_space = space_before_visarga_regex().replace_all(&out, "$1ঃ");
    if after_visarga_space != out {
        out = after_visarga_space.into_owned();
        fixes += 1;
    }

    // 6. Double/multiple spaces (preserve newlines)
    let after_spaces = multi_space_regex().replace_all(&out, " ");
    if after_spaces != out {
        out = after_spaces.into_owned();
        fixes += 1;
    }

    (out, fixes)
}

fn convert_digits_en_to_bn(text: &str) -> String {
    text.chars()
        .map(|ch| en_to_bn_digit(ch).unwrap_or(ch))
        .collect()
}

fn convert_digits_bn_to_en(text: &str) -> String {
    text.chars()
        .map(|ch| bn_to_en_digit(ch).unwrap_or(ch))
        .collect()
}

/// Converts a single Bijoy ANSI text chunk to Bangla Unicode using a 4-stage state machine:
/// 1) Greedy multi-char conjunct/ligature matching + single-char decoding
/// 2) Pre-base vowel reordering across full consonant clusters (and attached Reph marker)
/// 3) Reph reordering before the preceding consonant cluster (skipping trailing vowel signs)
/// 4) Two-part vowel composition (ে+া -> ো, ে+ৗ -> ৌ)
fn convert_bijoy_chunk_to_unicode(input: &str, convert_digits: bool) -> String {
    let mut raw = String::with_capacity(input.len() * 2);
    let mut rest = input;

    while !rest.is_empty() {
        let mut matched = false;
        for (bijoy_seq, uni_seq) in BIJOY_TO_UNICODE_MULTI {
            if rest.starts_with(*bijoy_seq) {
                raw.push_str(uni_seq);
                rest = &rest[bijoy_seq.len()..];
                matched = true;
                break;
            }
        }
        if matched {
            continue;
        }

        let ch = match rest.chars().next() {
            Some(c) => c,
            None => break,
        };
        rest = &rest[ch.len_utf8()..];

        if let Some(pre) = bijoy_pre_vowel(ch) {
            raw.push(PRE_VOWEL_MARKER);
            raw.push(pre);
        } else if let Some(post) = bijoy_post_vowel(ch) {
            raw.push(post);
        } else if ch == '©' {
            raw.push(REPH_MARKER);
        } else if let Some(mapped) = bijoy_single_to_unicode(ch) {
            raw.push_str(mapped);
        } else if convert_digits {
            raw.push(en_to_bn_digit(ch).unwrap_or(ch));
        } else {
            raw.push(ch);
        }
    }

    // Stage 2: Reorder pre-base vowels past following consonant cluster
    let chars: Vec<char> = raw.chars().collect();
    let mut after_pre = Vec::with_capacity(chars.len());
    let mut idx = 0usize;

    while idx < chars.len() {
        if chars[idx] == PRE_VOWEL_MARKER && idx + 1 < chars.len() {
            let pre_vowel = chars[idx + 1];
            idx += 2;

            let mut cluster = Vec::new();
            if idx < chars.len() && is_bangla_consonant(chars[idx]) {
                cluster.push(chars[idx]);
                idx += 1;
                while idx + 1 < chars.len()
                    && chars[idx] == '্'
                    && is_bangla_consonant(chars[idx + 1])
                {
                    cluster.push('্');
                    cluster.push(chars[idx + 1]);
                    idx += 2;
                }
                if idx < chars.len() && chars[idx] == REPH_MARKER {
                    cluster.push(REPH_MARKER);
                    idx += 1;
                }
            }

            if !cluster.is_empty() {
                after_pre.extend(cluster);
                after_pre.push(pre_vowel);
            } else {
                after_pre.push(pre_vowel);
            }
        } else {
            after_pre.push(chars[idx]);
            idx += 1;
        }
    }

    // Stage 3: Reorder Reph marker before preceding consonant cluster
    let mut final_chars: Vec<char> = Vec::with_capacity(after_pre.len());
    for ch in after_pre {
        if ch == REPH_MARKER {
            let mut insert_at = final_chars.len();
            while insert_at > 0 && is_bangla_vowel_sign(final_chars[insert_at - 1]) {
                insert_at -= 1;
            }
            if insert_at > 0 && is_bangla_consonant(final_chars[insert_at - 1]) {
                insert_at -= 1;
                while insert_at >= 2
                    && final_chars[insert_at - 1] == '্'
                    && is_bangla_consonant(final_chars[insert_at - 2])
                {
                    insert_at -= 2;
                }
            }
            final_chars.insert(insert_at, '্');
            final_chars.insert(insert_at, 'র');
        } else {
            final_chars.push(ch);
        }
    }

    // Stage 4: Compose ে+া -> ো and ে+ৗ -> ৌ
    let composed: String = final_chars.into_iter().collect();
    composed.replace("ো", "ো").replace("ৌ", "ৌ")
}

fn convert_unicode_cluster_to_bijoy(cluster: &str) -> String {
    for (uni_seq, bijoy_seq) in UNICODE_TO_BIJOY_CONJUNCTS {
        if cluster == *uni_seq {
            return (*bijoy_seq).to_string();
        }
    }

    let mut remaining = cluster;
    let mut result = String::new();

    while !remaining.is_empty() {
        let mut matched = false;
        for (uni_seq, bijoy_seq) in UNICODE_TO_BIJOY_CONJUNCTS {
            if remaining.starts_with(*uni_seq) {
                result.push_str(bijoy_seq);
                remaining = &remaining[uni_seq.len()..];
                matched = true;
                break;
            }
        }
        if matched {
            continue;
        }

        if remaining.starts_with("্র") {
            result.push('«');
            remaining = &remaining["্র".len()..];
            continue;
        }
        if remaining.starts_with("্য") {
            result.push('¨');
            remaining = &remaining["্য".len()..];
            continue;
        }

        let first = match remaining.chars().next() {
            Some(c) => c,
            None => break,
        };
        if let Some(mapped) = unicode_single_to_bijoy(first) {
            result.push_str(mapped);
        } else {
            result.push(first);
        }
        remaining = &remaining[first.len_utf8()..];
    }

    result
}

/// Converts a Bangla Unicode text chunk to Bijoy ANSI (SutonnyMJ).
fn convert_unicode_chunk_to_bijoy(input: &str, convert_digits: bool) -> String {
    let normalized = input
        .replace('ো', "ো")
        .replace('ৌ', "ৌ")
        .replace("য\u{09BC}", "য়")
        .replace("ড\u{09BC}", "ড়")
        .replace("ঢ\u{09BC}", "ঢ়");

    let chars: Vec<char> = normalized.chars().collect();
    let mut out = String::with_capacity(input.len());
    let mut i = 0usize;

    while i < chars.len() {
        let ch = chars[i];

        if !is_bangla_unicode(ch) {
            if convert_digits {
                out.push(en_to_bn_digit(ch).unwrap_or(ch));
            } else {
                out.push(ch);
            }
            i += 1;
            continue;
        }

        if let Some(ascii_digit) = bn_to_en_digit(ch) {
            out.push(ascii_digit);
            i += 1;
            continue;
        }

        // Detect Reph (র্ followed by consonant)
        let mut has_reph = false;
        if ch == 'র'
            && i + 2 < chars.len()
            && chars[i + 1] == '্'
            && is_bangla_consonant(chars[i + 2])
        {
            has_reph = true;
            i += 2;
        }

        if i < chars.len() && is_bangla_consonant(chars[i]) {
            let mut cluster_end = i + 1;
            while cluster_end + 1 < chars.len()
                && chars[cluster_end] == '্'
                && is_bangla_consonant(chars[cluster_end + 1])
            {
                cluster_end += 2;
            }
            let cluster_uni: String = chars[i..cluster_end].iter().collect();
            i = cluster_end;

            let cluster_bijoy = convert_unicode_cluster_to_bijoy(&cluster_uni);

            let mut pre_vowel = String::new();
            let mut post_vowel = String::new();

            while i < chars.len() {
                let sign = chars[i];
                if let Some(pb) = unicode_to_bijoy_pre_vowel(sign) {
                    pre_vowel.push(pb);
                    i += 1;
                } else if let Some(postb) = unicode_to_bijoy_post_vowel(sign) {
                    post_vowel.push(postb);
                    i += 1;
                } else {
                    break;
                }
            }

            // Special SutonnyMJ vowel ligatures
            let mut body = cluster_bijoy;
            if cluster_uni == "গ" && post_vowel == "y" {
                body = "¸".to_string();
                post_vowel.clear();
            } else if cluster_uni == "র" && post_vowel == "y" {
                body = "iæ".to_string();
                post_vowel.clear();
            } else if cluster_uni == "র" && post_vowel == "~" {
                body = "iƒ".to_string();
                post_vowel.clear();
            } else if cluster_uni == "শ" && post_vowel == "y" {
                body = "ï".to_string();
                post_vowel.clear();
            } else if cluster_uni == "হ" && post_vowel == "y" {
                body = "û".to_string();
                post_vowel.clear();
            } else if cluster_uni == "হ" && post_vowel == "„" {
                body = "ü".to_string();
                post_vowel.clear();
            } else if cluster_uni == "ন্ত" && post_vowel == "y" {
                body = "š‘".to_string();
                post_vowel.clear();
            }

            out.push_str(&pre_vowel);
            out.push_str(&body);
            if has_reph {
                out.push('©');
            }
            out.push_str(&post_vowel);
            continue;
        }

        if let Some(mapped) = unicode_single_to_bijoy(ch) {
            out.push_str(mapped);
        } else if let Some(pre) = unicode_to_bijoy_pre_vowel(ch) {
            out.push(pre);
        } else if let Some(post) = unicode_to_bijoy_post_vowel(ch) {
            out.push(post);
        } else {
            out.push(ch);
        }
        i += 1;
    }

    out
}

/// Converts text with Smart Language Isolation, optional auto-cleaner, and optional digit conversion.
pub fn convert_text(
    text: &str,
    mode: ConversionMode,
    options: &ConversionOptions,
) -> ConversionResult {
    if text.is_empty() {
        return ConversionResult {
            output: String::new(),
            detected_mode: "ascii".to_string(),
            stats: ConversionStats {
                chars_processed: 0,
                english_tokens_preserved: 0,
                cleanups_applied: 0,
            },
        };
    }

    let detected = detect_encoding(text);
    let effective_mode = match mode {
        ConversionMode::AutoDetect => match detected {
            "mojibake" => ConversionMode::RepairMojibake,
            "unicode" => ConversionMode::UnicodeToBijoy,
            _ => ConversionMode::BijoyToUnicode,
        },
        other => other,
    };

    if effective_mode == ConversionMode::RepairMojibake {
        let (mut repaired, mut cleanups) = repair_mojibake_raw(text);
        if options.auto_cleaner {
            let (cleaned, fixes) = clean_bangla_unicode(&repaired);
            repaired = cleaned;
            cleanups += fixes;
        }
        if options.convert_digits {
            repaired = convert_digits_en_to_bn(&repaired);
        }
        return ConversionResult {
            output: repaired,
            detected_mode: "mojibake".to_string(),
            stats: ConversionStats {
                chars_processed: text.chars().count(),
                english_tokens_preserved: 0,
                cleanups_applied: cleanups,
            },
        };
    }

    // Smart Language Isolation: replace URLs/emails (and ASCII words in Unicode->Bijoy) with tokens
    let mut placeholders: Vec<String> = Vec::new();
    let mut tokenized = text.to_string();

    if options.keep_english_intact {
        tokenized = url_email_regex()
            .replace_all(&tokenized, |caps: &regex::Captures| {
                let idx = placeholders.len();
                placeholders.push(caps[0].to_string());
                format!("\u{E010}{}\u{E011}", idx)
            })
            .into_owned();

        if effective_mode == ConversionMode::UnicodeToBijoy {
            tokenized = ascii_word_regex()
                .replace_all(&tokenized, |caps: &regex::Captures| {
                    let idx = placeholders.len();
                    placeholders.push(caps[0].to_string());
                    format!("\u{E010}{}\u{E011}", idx)
                })
                .into_owned();
        }
    }

    // Process non-placeholder slices while restoring isolated tokens verbatim
    let mut output = String::with_capacity(tokenized.len() * 2);
    let mut cursor = 0usize;

    while cursor < tokenized.len() {
        if let Some(rel_start) = tokenized[cursor..].find('\u{E010}') {
            let start = cursor + rel_start;
            let chunk = &tokenized[cursor..start];
            if !chunk.is_empty() {
                output.push_str(&convert_chunk(chunk, effective_mode, options.convert_digits));
            }
            if let Some(rel_end) = tokenized[start..].find('\u{E011}') {
                let end = start + rel_end;
                let id_str = &tokenized[start + '\u{E010}'.len_utf8()..end];
                if let Ok(idx) = id_str.parse::<usize>() {
                    if let Some(original) = placeholders.get(idx) {
                        output.push_str(original);
                    }
                }
                cursor = end + '\u{E011}'.len_utf8();
            } else {
                cursor = tokenized.len();
            }
        } else {
            let chunk = &tokenized[cursor..];
            output.push_str(&convert_chunk(chunk, effective_mode, options.convert_digits));
            break;
        }
    }

    let mut cleanups_applied = 0usize;
    if options.auto_cleaner && effective_mode == ConversionMode::BijoyToUnicode {
        let (cleaned, fixes) = clean_bangla_unicode(&output);
        output = cleaned;
        cleanups_applied = fixes;
    }

    // When converting Unicode->Bijoy with convert_digits off, preserve ASCII digits inside English words
    // and convert standalone Bangla digits to ASCII digits (already handled per-chunk).
    if options.convert_digits && effective_mode == ConversionMode::BijoyToUnicode {
        output = convert_digits_en_to_bn(&output);
    }

    ConversionResult {
        output,
        detected_mode: detected.to_string(),
        stats: ConversionStats {
            chars_processed: text.chars().count(),
            english_tokens_preserved: placeholders.len(),
            cleanups_applied,
        },
    }
}

fn convert_chunk(chunk: &str, mode: ConversionMode, convert_digits: bool) -> String {
    match mode {
        ConversionMode::BijoyToUnicode => convert_bijoy_chunk_to_unicode(chunk, convert_digits),
        ConversionMode::UnicodeToBijoy => convert_unicode_chunk_to_bijoy(chunk, convert_digits),
        ConversionMode::RepairMojibake => repair_mojibake_raw(chunk).0,
        ConversionMode::AutoDetect => chunk.to_string(),
    }
}

/// Convenience wrapper for the `repair_mojibake` Tauri IPC command.
pub fn repair_mojibake(text: &str) -> ConversionResult {
    convert_text(
        text,
        ConversionMode::RepairMojibake,
        &ConversionOptions::default(),
    )
}

/// Helper exposed for callers that want explicit digit conversion direction.
pub fn convert_digits(text: &str, to_bangla: bool) -> String {
    if to_bangla {
        convert_digits_en_to_bn(text)
    } else {
        convert_digits_bn_to_en(text)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn b2u(input: &str) -> String {
        convert_text(
            input,
            ConversionMode::BijoyToUnicode,
            &ConversionOptions::default(),
        )
        .output
    }

    fn u2b(input: &str) -> String {
        convert_text(
            input,
            ConversionMode::UnicodeToBijoy,
            &ConversionOptions::default(),
        )
        .output
    }

    // --- 1..5: Empty, ASCII & Table Completeness ---
    #[test]
    fn t01_empty_input() {
        assert_eq!(b2u(""), "");
        assert_eq!(u2b(""), "");
    }

    #[test]
    fn t02_mapping_tables_exceed_450_entries() {
        assert!(BIJOY_TO_UNICODE_MULTI.len() >= 450);
        assert!(UNICODE_TO_BIJOY_CONJUNCTS.len() >= 450);
    }

    #[test]
    fn t03_detect_encoding_ascii() {
        assert_eq!(detect_encoding("Hello World 123"), "ascii");
        assert_eq!(detect_encoding(""), "ascii");
    }

    #[test]
    fn t04_detect_encoding_unicode() {
        assert_eq!(detect_encoding("বাংলাদেশ সরকার"), "unicode");
    }

    #[test]
    fn t05_detect_encoding_bijoy() {
        assert_eq!(detect_encoding("Avwg evsjvq Mvb MvB|"), "bijoy");
    }

    // --- 6..12: Independent Vowels & Basic Words ---
    #[test]
    fn t06_independent_vowels_b2u() {
        assert_eq!(b2u("A Av B C D E F G H I J"), "অ আ ই ঈ উ ঊ ঋ এ ঐ ও ঔ");
    }

    #[test]
    fn t07_independent_vowels_u2b() {
        assert_eq!(u2b("অ আ ই ঈ উ ঊ ঋ এ ঐ ও ঔ"), "A Av B C D E F G H I J");
    }

    #[test]
    fn t08_basic_sentence_b2u() {
        assert_eq!(b2u("Avwg evsjvq Mvb MvB|"), "আমি বাংলায় গান গাই।");
    }

    #[test]
    fn t09_basic_sentence_u2b() {
        assert_eq!(u2b("আমি বাংলায় গান গাই।"), "Avwg evsjvq Mvb MvB|");
    }

    #[test]
    fn t10_bangladesh_sorkar_b2u() {
        assert_eq!(
            b2u("MYcÖRvZšÎx evsjv‡`k miKvi"),
            "গণপ্রজাতন্ত্রী বাংলাদেশ সরকার"
        );
    }

    #[test]
    fn t11_shikkha_montronaloy_b2u() {
        assert_eq!(b2u("wk¶v gšÎYvjq"), "শিক্ষা মন্ত্রণালয়");
    }

    #[test]
    fn t12_dari_and_double_dari() {
        assert_eq!(b2u("evsjv| \\"), "বাংলা। ॥");
        assert_eq!(u2b("বাংলা। ॥"), "evsjv| \\");
    }

    // --- 13..20: Pre-Base Vowel Reordering (ি, ে, ৈ, ো, ৌ) ---
    #[test]
    fn t13_pre_vowel_i_kar_single() {
        assert_eq!(b2u("wK"), "কি");
        assert_eq!(b2u("w`b"), "দিন");
    }

    #[test]
    fn t14_pre_vowel_i_kar_conjunct() {
        assert_eq!(b2u("wµqv"), "ক্রিয়া");
        assert_eq!(b2u("wk¶K"), "শিক্ষক");
    }

    #[test]
    fn t15_pre_vowel_e_kar() {
        assert_eq!(b2u("‡`k"), "দেশ");
        assert_eq!(b2u("‡cÖg"), "প্রেম");
    }

    #[test]
    fn t16_pre_vowel_ai_kar() {
        assert_eq!(b2u("‰Zwi"), "তৈরি");
        assert_eq!(b2u("‰`wbK"), "দৈনিক");
    }

    #[test]
    fn t17_two_part_o_kar_composition() {
        assert_eq!(b2u("‡mvbvi"), "সোনার");
        assert_eq!(b2u("‡Kv‡bv"), "কোনো");
    }

    #[test]
    fn t18_two_part_ou_kar_composition() {
        assert_eq!(b2u("‡MŠie"), "গৌরব");
        assert_eq!(b2u("‡KŠkj"), "কৌশল");
    }

    #[test]
    fn t19_reverse_o_and_ou_kar_u2b() {
        assert_eq!(u2b("সোনার"), "‡mvbvi");
        assert_eq!(u2b("গৌরব"), "‡MŠie");
    }

    #[test]
    fn t20_pre_vowel_alt_glyphs() {
        assert_eq!(b2u("†`k"), "দেশ");
        assert_eq!(b2u("ˆZwi"), "তৈরি");
    }

    // --- 21..26: Reph (র্), Ra-phala (্র), Ya-phala (্য) ---
    #[test]
    fn t21_reph_purbo() {
        assert_eq!(b2u("c~e©"), "পূর্ব");
        assert_eq!(u2b("পূর্ব"), "c~e©");
    }

    #[test]
    fn t22_reph_kormi() {
        assert_eq!(b2u("Kg©x"), "কর্মী");
        assert_eq!(u2b("কর্মী"), "Kg©x");
    }

    #[test]
    fn t23_reph_surjo() {
        assert_eq!(b2u("m~h©"), "সূর্য");
        assert_eq!(u2b("সূর্য"), "m~h©");
    }

    #[test]
    fn t24_reph_with_pre_vowel() {
        assert_eq!(b2u("‡evW©"), "বোর্ড");
    }

    #[test]
    fn t25_ra_phala_words() {
        assert_eq!(b2u("cÖKvk"), "প্রকাশ");
        assert_eq!(b2u("MÖvg"), "গ্রাম");
        assert_eq!(b2u("kÖg"), "শ্রম");
    }

    #[test]
    fn t26_ya_phala_words() {
        assert_eq!(b2u("e¨envi"), "ব্যবহার");
        assert_eq!(b2u("K¨v‡giv"), "ক্যামেরা");
    }

    // --- 27..39: Complex Conjuncts (ক্ষ, ক্ষ্ম, জ্ঞ, ত্ত, ত্র, ঞ্জ, ঙ্গ, etc.) ---
    #[test]
    fn t27_conjunct_ksha_and_variants() {
        assert_eq!(b2u("¶gv"), "ক্ষমা");
        assert_eq!(b2u("ÿgv"), "ক্ষমা");
        assert_eq!(b2u("¶¥"), "ক্ষ্ম");
    }

    #[test]
    fn t28_conjunct_jnya() {
        assert_eq!(b2u("weÁvb"), "বিজ্ঞান");
        assert_eq!(u2b("বিজ্ঞান"), "weÁvb");
    }

    #[test]
    fn t29_conjunct_tta_and_tra() {
        assert_eq!(b2u("DËi"), "উত্তর");
        assert_eq!(b2u("cÎ"), "পত্র");
    }

    #[test]
    fn t30_conjunct_nja_nga_nka() {
        assert_eq!(b2u("MÄ"), "গঞ্জ");
        assert_eq!(b2u("e½"), "বঙ্গ");
        assert_eq!(b2u("A¼"), "অঙ্ক");
    }

    #[test]
    fn t31_conjunct_shna_krishna() {
        assert_eq!(b2u("K…ò"), "কৃষ্ণ");
        assert_eq!(b2u("weòy"), "বিষ্ণু");
    }

    #[test]
    fn t32_conjunct_brahmaputra() {
        assert_eq!(b2u("eªþcyÎ"), "ব্রহ্মপুত্র");
    }

    #[test]
    fn t33_conjunct_ntra_stra() {
        assert_eq!(b2u("gšÎ"), "মন্ত্র");
        assert_eq!(b2u("A¯Î"), "অস্ত্র");
    }

    #[test]
    fn t34_conjunct_ntu_ru_ruu_gu_shu_hu() {
        assert_eq!(b2u("wKš‘"), "কিন্তু");
        assert_eq!(b2u("iæwU"), "রুটি");
        assert_eq!(b2u("iƒc"), "রূপ");
        assert_eq!(b2u("¸Y"), "গুণ");
        assert_eq!(b2u("ïiæ"), "শুরু");
        assert_eq!(b2u("ûg"), "হুম");
    }

    #[test]
    fn t35_conjunct_ddha_dba_dhba() {
        assert_eq!(b2u("hy×"), "যু্র");
        assert_eq!(b2u("Øx‡c"), "দ্বীপে");
        assert_eq!(b2u("Ùwb"), "ধ্বনি");
    }

    #[test]
    fn t36_conjunct_boddho_biddya_buddhi() {
        assert_eq!(b2u("ewÏ"), "বদ্দি");
        assert_eq!(b2u("eywÐ"), "বুদ্ধি");
        assert_eq!(b2u("we`¨vjq"), "বিদ্যালয়");
    }

    #[test]
    fn t37_conjunct_sta_stha_spa_ska() {
        assert_eq!(b2u("cÖ¯Íve"), "প্রস্তাব");
        assert_eq!(b2u("¯’vb"), "স্থান");
        assert_eq!(b2u("¯úó"), "স্পষ্ট");
        assert_eq!(b2u("¯‹zj"), "স্কুল");
    }

    #[test]
    fn t38_conjunct_shta_shthaa() {
        assert_eq!(b2u("cÖwZôv"), "প্রতিষ্ঠা");
        assert_eq!(b2u("bó"), "নষ্ট");
    }

    #[test]
    fn t39_conjunct_mpa_mba_mbha_mma() {
        assert_eq!(b2u("m¤úK©"), "সম্পর্ক");
        assert_eq!(b2u("m¤^j"), "সম্বল");
        assert_eq!(b2u("m¤¢e"), "সম্ভব");
        assert_eq!(b2u("m¤§vb"), "সম্মান");
    }

    // --- 40..45: Smart Language Isolation ---
    #[test]
    fn t40_url_preserved_b2u() {
        let out = b2u("‡f‡Rv https://bangladesh.gov.bd Gi Rb¨");
        assert!(out.contains("https://bangladesh.gov.bd"));
    }

    #[test]
    fn t41_email_preserved_b2u() {
        let out = b2u("‡gBj: info@lipifix.local");
        assert!(out.contains("info@lipifix.local"));
    }

    #[test]
    fn t42_url_and_email_preserved_u2b() {
        let out = u2b("বাংলাদেশ https://bangladesh.gov.bd এবং admin@lipifix.local ঠিক আছে।");
        assert!(out.contains("https://bangladesh.gov.bd"));
        assert!(out.contains("admin@lipifix.local"));
    }

    #[test]
    fn t43_english_words_preserved_u2b() {
        let res = convert_text(
            "আমি MS Word এবং Excel ব্যবহার করি।",
            ConversionMode::UnicodeToBijoy,
            &ConversionOptions {
                keep_english_intact: true,
                auto_cleaner: true,
                convert_digits: false,
            },
        );
        assert!(res.output.contains("MS"));
        assert!(res.output.contains("Word"));
        assert!(res.output.contains("Excel"));
        assert!(res.stats.english_tokens_preserved >= 3);
    }

    #[test]
    fn t44_english_isolation_disabled_still_safe() {
        let res = convert_text(
            "বাংলা test",
            ConversionMode::UnicodeToBijoy,
            &ConversionOptions {
                keep_english_intact: false,
                auto_cleaner: true,
                convert_digits: false,
            },
        );
        assert!(res.output.contains("test"));
        assert_eq!(res.stats.english_tokens_preserved, 0);
    }

    #[test]
    fn t45_ascii_punctuation_preserved() {
        let out = u2b("নাম: করিম, ID: (BD-104) [OK]!");
        assert!(out.contains("ID:"));
        assert!(out.contains("(BD-104)"));
        assert!(out.contains("[OK]!"));
    }

    // --- 46..51: Post-Conversion Cleaner ---
    #[test]
    fn t46_cleaner_fixes_broken_nuktas() {
        let (cleaned, fixes) = clean_bangla_unicode("য\u{09BC} ড\u{09BC} ঢ\u{09BC}");
        assert_eq!(cleaned, "য় ড় ঢ়");
        assert!(fixes >= 3);
    }

    #[test]
    fn t47_cleaner_composes_split_kar_signs() {
        let (cleaned, _) = clean_bangla_unicode("কোন বৌ");
        assert_eq!(cleaned, "কোন বৌ");
    }

    #[test]
    fn t48_cleaner_dedupes_repeated_vowel_and_hasanta() {
        let (cleaned, fixes) = clean_bangla_unicode("বাাংলাা ক্্ক");
        assert_eq!(cleaned, "বাংলা ক্ক");
        assert!(fixes >= 1);
    }

    #[test]
    fn t49_cleaner_fixes_double_spaces_keeps_newlines() {
        let (cleaned, _) = clean_bangla_unicode("আমি   বাংলায়\nগান    গাই");
        assert_eq!(cleaned, "আমি বাংলায়\nগান গাই");
    }

    #[test]
    fn t50_cleaner_fixes_visarga_colon_confusion() {
        let (cleaned, _) = clean_bangla_unicode("দু:খ এবং স্বত ঃস্ফূর্ত");
        assert_eq!(cleaned, "দুঃখ এবং স্বতঃস্ফূর্ত");
    }

    #[test]
    fn t51_cleaner_removes_stray_space_before_kar() {
        let (cleaned, _) = clean_bangla_unicode("ক া ম");
        assert_eq!(cleaned, "কা ম");
    }

    // --- 52..57: Mojibake Recovery ---
    #[test]
    fn t52_mojibake_detect() {
        assert_eq!(detect_encoding("à¦¬à¦¾à¦‚à¦²à¦¾"), "mojibake");
    }

    #[test]
    fn t53_mojibake_bangla_word() {
        let res = repair_mojibake("à¦¬à¦¾à¦‚à¦²à¦¾");
        assert_eq!(res.output, "বাংলা");
    }

    #[test]
    fn t54_mojibake_full_sentence_cp1252() {
        let res = repair_mojibake("à¦†à¦®à¦¿ à¦¬à¦¾à¦‚à¦²à¦¾à§Ÿ à¦—à¦¾à¦¨ à¦—à¦¾à¦‡");
        assert_eq!(res.output, "আমি বাংলায় গান গাই");
    }

    #[test]
    fn t55_mojibake_mixed_with_clean_ascii() {
        let res = repair_mojibake("Title: à¦¬à¦¾à¦‚à¦²à¦¾ (2026)");
        assert_eq!(res.output, "Title: বাংলা (2026)");
    }

    #[test]
    fn t56_mojibake_clean_unicode_unchanged() {
        let res = repair_mojibake("বাংলাদেশ আমার দেশ।");
        assert_eq!(res.output, "বাংলাদেশ আমার দেশ।");
    }

    #[test]
    fn t57_auto_detect_routes_mojibake() {
        let res = convert_text(
            "à¦¬à¦¾à¦‚à¦²à¦¾",
            ConversionMode::AutoDetect,
            &ConversionOptions::default(),
        );
        assert_eq!(res.output, "বাংলা");
        assert_eq!(res.detected_mode, "mojibake");
    }

    // --- 58..61: Digit Conversion & Roundtrips ---
    #[test]
    fn t58_digits_en_to_bn() {
        assert_eq!(convert_digits("2026-12-31", true), "২০২৬-১২-৩১");
    }

    #[test]
    fn t59_digits_bn_to_en() {
        assert_eq!(convert_digits("২০২৬-১২-৩১", false), "2026-12-31");
    }

    #[test]
    fn t60_digits_option_in_b2u() {
        let res = convert_text(
            "evsjv‡`k 2026",
            ConversionMode::BijoyToUnicode,
            &ConversionOptions {
                keep_english_intact: true,
                auto_cleaner: true,
                convert_digits: true,
            },
        );
        assert_eq!(res.output, "বাংলাদেশ ২০২৬");
    }

    #[test]
    fn t61_roundtrip_core_words() {
        for word in ["বাংলাদেশ", "বিজ্ঞান", "কর্মী", "পূর্ব", "সূর্য", "সোনার", "গৌরব"] {
            let bijoy = u2b(word);
            let back = b2u(&bijoy);
            assert_eq!(back, word, "roundtrip failed for {word} via {bijoy}");
        }
    }
}
