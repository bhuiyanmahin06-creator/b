import {
  BIJOY_POST_VOWELS,
  BIJOY_PRE_VOWELS,
  BIJOY_TO_UNICODE_MULTI,
  BIJOY_TO_UNICODE_SINGLE,
  BN_TO_EN_DIGITS,
  CP1252_CHAR_TO_BYTE,
  EN_TO_BN_DIGITS,
  UNICODE_TO_BIJOY_CONJUNCTS,
  UNICODE_TO_BIJOY_POST_VOWELS,
  UNICODE_TO_BIJOY_PRE_VOWELS,
  UNICODE_TO_BIJOY_SINGLE,
} from './mappingTables';
import type { ConversionMode, ConversionOptions, ConversionResult } from '../types';

const BANGLA_UNICODE_REGEX = /[\u0980-\u09FF\u0964\u0965]/;
const BANGLA_CONSONANTS = new Set(
  'কখগঘঙচছজঝঞটঠডঢণতথদধনপফবভমযরলশষসহড়ঢ়য়'.split('')
);
const BANGLA_VOWEL_SIGNS = new Set('ািীুূৃেৈোৌংঃঁ'.split(''));
const URL_OR_EMAIL_REGEX =
  /(https?:\/\/[^\s]+|www\.[^\s]+|[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/g;

// Pre-sort multi-char maps by key length descending for greedy matching
const BIJOY_MULTI_SORTED = [...BIJOY_TO_UNICODE_MULTI].sort(
  (a, b) => b[0].length - a[0].length
);
const UNICODE_CONJUNCTS_SORTED = [...UNICODE_TO_BIJOY_CONJUNCTS].sort(
  (a, b) => b[0].length - a[0].length
);

const isBanglaConsonant = (ch: string): boolean => BANGLA_CONSONANTS.has(ch);

const isLikelyMojibake = (text: string): boolean => {
  // Classic UTF-8 Bangla interpreted as Windows-1252 / Latin-1 starts with à¦ or à§
  return /à¦|à§|ÃƒÂ|Ã Â|â€/.test(text);
};

export function detectTextEncoding(
  text: string
): 'bijoy' | 'unicode' | 'mojibake' | 'mixed' | 'ascii' {
  if (!text.trim()) return 'ascii';
  if (isLikelyMojibake(text)) return 'mojibake';

  let banglaUnicodeCount = 0;
  let bijoyHighSignalCount = 0;
  let bijoyAsciiHintCount = 0;

  for (const ch of text) {
    if (BANGLA_UNICODE_REGEX.test(ch)) {
      banglaUnicodeCount++;
    } else if (
      '‡†ˆ‰Š©«ª¨¶ÿÁÁòþËÄ½¼ÂÊÈÉÎ³µ¸ïûüýôó÷øùúš›¯®¤¡^¥¬œ§‹’Í¢£Ö×ÔÕÒÓ„…‚ƒ~'.includes(ch)
    ) {
      bijoyHighSignalCount++;
    } else if ('AvwgKLMNOPQRSTUVXYZ_`abcdefghijklmnoqrstuvxyz|'.includes(ch)) {
      bijoyAsciiHintCount++;
    }
  }

  if (banglaUnicodeCount > 0 && bijoyHighSignalCount > 0) {
    return 'mixed';
  }
  if (banglaUnicodeCount > 0) {
    return 'unicode';
  }
  if (
    bijoyHighSignalCount > 0 ||
    /\b(Avwg|evsjv|Avgvi|‡Zvgvi|K‡i|n‡q|Avgiv|evsjv‡`k)\b/.test(text) ||
    bijoyAsciiHintCount > 3
  ) {
    return 'bijoy';
  }
  return 'ascii';
}

export function repairMojibakeText(input: string): {
  output: string;
  repaired: boolean;
} {
  if (!input) return { output: '', repaired: false };

  let current = input;
  let changed = false;

  // Try up to 3 decoding passes for double/triple-encoded UTF-8/CP1252 strings
  for (let pass = 0; pass < 3; pass++) {
    if (!isLikelyMojibake(current)) break;

    const bytes: number[] = [];
    let convertible = true;

    for (const ch of current) {
      const code = ch.charCodeAt(0);
      if (code <= 0xff) {
        bytes.push(code);
      } else if (CP1252_CHAR_TO_BYTE[code] !== undefined) {
        bytes.push(CP1252_CHAR_TO_BYTE[code]);
      } else {
        // Non-CP1252 unicode character inside mixed string: flush or bail per segment
        convertible = false;
        break;
      }
    }

    if (convertible) {
      try {
        const decoded = new TextDecoder('utf-8', { fatal: true }).decode(
          new Uint8Array(bytes)
        );
        if (decoded && decoded !== current) {
          current = decoded;
          changed = true;
          continue;
        }
      } catch {
        // Fall through to segment-based recovery
      }
    }

    // Segment-by-segment recovery when text mixes clean Bangla/ASCII with garbled spans
    const recovered = current.replace(
      /(?:à[¦§][\x80-\xFF\u0152-\u2122]?)+/g,
      (segment) => {
        const segBytes: number[] = [];
        for (const c of segment) {
          const code = c.charCodeAt(0);
          if (code <= 0xff) {
            segBytes.push(code);
          } else if (CP1252_CHAR_TO_BYTE[code] !== undefined) {
            segBytes.push(CP1252_CHAR_TO_BYTE[code]);
          } else {
            return segment;
          }
        }
        try {
          return new TextDecoder('utf-8', { fatal: true }).decode(
            new Uint8Array(segBytes)
          );
        } catch {
          return segment;
        }
      }
    );

    if (recovered !== current) {
      current = recovered;
      changed = true;
    } else {
      break;
    }
  }

  return { output: current, repaired: changed };
}

export function cleanBanglaUnicode(text: string): {
  cleaned: string;
  fixes: number;
} {
  let out = text;
  let fixes = 0;

  const applyRule = (pattern: RegExp, replacement: string) => {
    const next = out.replace(pattern, replacement);
    if (next !== out) {
      fixes++;
      out = next;
    }
  };

  // 1. Broken Nuktas: য + ় -> য়, ড + ় -> ড়, ঢ + ় -> ঢ়
  applyRule(/য\u09BC/g, 'য়');
  applyRule(/ড\u09BC/g, 'ড়');
  applyRule(/ঢ\u09BC/g, 'ঢ়');

  // 2. Compose two-part vowel signs: ে + া -> ো, ে + ৗ -> ৌ
  applyRule(/ো/g, 'ো');
  applyRule(/ৌ/g, 'ৌ');

  // 3. Duplicate consecutive vowel signs or hasanta
  applyRule(/([ািীুূৃেৈোৌ])\1+/g, '$1');
  applyRule(/্+/g, '্');

  // 4. Visarga vs Colon confusion: Bangla letter followed directly by ':' inside a Bangla word -> ঃ
  // Only convert standalone ':' sandwiched inside a Bangla word (e.g. দু:খ -> দুঃখ, স্বতঃস্ফূর্ত)
  applyRule(/([\u0980-\u09FF]):([\u0980-\u09FF])/g, '$1ঃ$2');
  applyRule(/([\u0980-\u09FF])\s+ঃ/g, '$1ঃ');

  // 6. Collapse multiple spaces (preserve line breaks and indentation at line start)
  applyRule(/([^\S\r\n]){2,}/g, ' ');

  return { cleaned: out, fixes };
}

function convertDigitsInText(
  text: string,
  direction: 'en-to-bn' | 'bn-to-en'
): string {
  if (direction === 'en-to-bn') {
    return text.replace(/[0-9]/g, (d) => EN_TO_BN_DIGITS[d] ?? d);
  }
  return text.replace(/[০-৯]/g, (d) => BN_TO_EN_DIGITS[d] ?? d);
}

// Convert a pure Bijoy ANSI chunk (no URLs/emails) to Bangla Unicode
function convertBijoyChunkToUnicode(
  input: string,
  convertDigits: boolean
): string {
  // Step 1: Decode raw Bijoy tokens into an intermediate stream where pre-vowels and Reph still sit in Bijoy positions
  let raw = '';
  let i = 0;

  while (i < input.length) {
    let matched = false;

    // Try multi-char sequences (longest first)
    for (const [bijoySeq, uniSeq] of BIJOY_MULTI_SORTED) {
      if (input.startsWith(bijoySeq, i)) {
        raw += uniSeq;
        i += bijoySeq.length;
        matched = true;
        break;
      }
    }
    if (matched) continue;

    const ch = input[i];
    if (BIJOY_PRE_VOWELS[ch]) {
      // Tag pre-base vowel with marker so reordering never mistakes an already-reordered sign
      raw += `\uE000${BIJOY_PRE_VOWELS[ch]}`;
      i++;
      continue;
    }

    if (BIJOY_POST_VOWELS[ch]) {
      raw += BIJOY_POST_VOWELS[ch];
      i++;
      continue;
    }

    if (ch === '©') {
      // Reph marker placed AFTER consonant cluster in Bijoy
      raw += '\uE001';
      i++;
      continue;
    }

    if (BIJOY_TO_UNICODE_SINGLE[ch] !== undefined) {
      raw += BIJOY_TO_UNICODE_SINGLE[ch];
      i++;
      continue;
    }

    if (convertDigits && EN_TO_BN_DIGITS[ch]) {
      raw += EN_TO_BN_DIGITS[ch];
      i++;
      continue;
    }

    raw += ch;
    i++;
  }

  // Step 2: Reorder pre-base vowels (\uE000 + vowel) past the following consonant cluster
  const chars = Array.from(raw);
  const afterPreVowel: string[] = [];
  let idx = 0;

  while (idx < chars.length) {
    if (chars[idx] === '\uE000' && idx + 1 < chars.length) {
      const preVowel = chars[idx + 1];
      idx += 2;

      // Consume the consonant cluster that follows the pre-base vowel
      const cluster: string[] = [];
      if (idx < chars.length && isBanglaConsonant(chars[idx])) {
        cluster.push(chars[idx]);
        idx++;
        while (
          idx + 1 < chars.length &&
          chars[idx] === '্' &&
          isBanglaConsonant(chars[idx + 1])
        ) {
          cluster.push('্', chars[idx + 1]);
          idx += 2;
        }
        // Also absorb trailing Reph marker if present right after cluster
        if (idx < chars.length && chars[idx] === '\uE001') {
          cluster.push('\uE001');
          idx++;
        }
      }

      if (cluster.length > 0) {
        afterPreVowel.push(...cluster, preVowel);
      } else {
        afterPreVowel.push(preVowel);
      }
    } else {
      afterPreVowel.push(chars[idx]);
      idx++;
    }
  }

  // Step 3: Reorder Reph (\uE001) BEFORE the preceding consonant cluster (and any vowel signs attached to it)
  const finalChars: string[] = [];
  for (let k = 0; k < afterPreVowel.length; k++) {
    const c = afterPreVowel[k];
    if (c === '\uE001') {
      // Walk backwards in finalChars over trailing vowel signs, then consonant cluster
      let insertAt = finalChars.length;
      while (insertAt > 0 && BANGLA_VOWEL_SIGNS.has(finalChars[insertAt - 1])) {
        insertAt--;
      }
      if (insertAt > 0 && isBanglaConsonant(finalChars[insertAt - 1])) {
        insertAt--;
        while (
          insertAt >= 2 &&
          finalChars[insertAt - 1] === '্' &&
          isBanglaConsonant(finalChars[insertAt - 2])
        ) {
          insertAt -= 2;
        }
      }
      finalChars.splice(insertAt, 0, 'র', '্');
    } else {
      finalChars.push(c);
    }
  }

  // Step 4: Compose ে + া -> ো and ে + ৗ -> ৌ
  let result = finalChars.join('');
  result = result.replace(/ো/g, 'ো').replace(/ৌ/g, 'ৌ');
  // Handle special pre-base 'ে' + consonant + 'া' cases
  return result;
}

// Convert a Bangla Unicode chunk to Bijoy ANSI (SutonnyMJ)
function convertUnicodeChunkToBijoy(
  input: string,
  convertDigits: boolean
): string {
  // Normalize composite vowels ো -> ে + া, ৌ -> ে + ৗ and nukta forms
  const normalized = input
    .replace(/ো/g, 'ো')
    .replace(/ৌ/g, 'ৌ')
    .replace(/য\u09BC/g, 'য়')
    .replace(/ড\u09BC/g, 'ড়')
    .replace(/ঢ\u09BC/g, 'ঢ়');

  const chars = Array.from(normalized);
  let out = '';
  let i = 0;

  while (i < chars.length) {
    const ch = chars[i];

    // Non-Bangla character (English words, punctuation, whitespace)
    if (!BANGLA_UNICODE_REGEX.test(ch)) {
      if (convertDigits && /[0-9]/.test(ch)) {
        out += EN_TO_BN_DIGITS[ch];
      } else {
        out += ch;
      }
      i++;
      continue;
    }

    // Bangla digits
    if (BN_TO_EN_DIGITS[ch] !== undefined) {
      out += convertDigits ? BN_TO_EN_DIGITS[ch] : BN_TO_EN_DIGITS[ch];
      i++;
      continue;
    }

    // Check if this starts a consonant cluster starting with Reph (র্)
    let hasReph = false;
    if (
      ch === 'র' &&
      i + 2 < chars.length &&
      chars[i + 1] === '্' &&
      isBanglaConsonant(chars[i + 2])
    ) {
      hasReph = true;
      i += 2; // Advance to base consonant
    }

    if (i < chars.length && isBanglaConsonant(chars[i])) {
      // Collect full consonant cluster
      let clusterEnd = i + 1;
      while (
        clusterEnd + 1 < chars.length &&
        chars[clusterEnd] === '্' &&
        isBanglaConsonant(chars[clusterEnd + 1])
      ) {
        clusterEnd += 2;
      }
      const clusterUni = chars.slice(i, clusterEnd).join('');
      i = clusterEnd;

      // Convert cluster to Bijoy
      const clusterBijoy = convertUnicodeClusterToBijoy(clusterUni);

      // Collect attached vowel signs (pre-base and post-base)
      let preVowelBijoy = '';
      let postVowelBijoy = '';

      while (i < chars.length) {
        const sign = chars[i];
        if (UNICODE_TO_BIJOY_PRE_VOWELS[sign]) {
          preVowelBijoy += UNICODE_TO_BIJOY_PRE_VOWELS[sign];
          i++;
        } else if (UNICODE_TO_BIJOY_POST_VOWELS[sign]) {
          postVowelBijoy += UNICODE_TO_BIJOY_POST_VOWELS[sign];
          i++;
        } else {
          break;
        }
      }

      // Special SutonnyMJ ligatures: গ+ু=¸, র+ু=iæ, র+ূ=iƒ, শ+ু=ï, হ+ু=û, হ+ৃ=ü, ন্ত+ু=š‘
      let combinedBody = clusterBijoy;
      if (clusterUni === 'গ' && postVowelBijoy === 'y') {
        combinedBody = '¸';
        postVowelBijoy = '';
      } else if (clusterUni === 'র' && postVowelBijoy === 'y') {
        combinedBody = 'iæ';
        postVowelBijoy = '';
      } else if (clusterUni === 'র' && postVowelBijoy === '~') {
        combinedBody = 'iƒ';
        postVowelBijoy = '';
      } else if (clusterUni === 'শ' && postVowelBijoy === 'y') {
        combinedBody = 'ï';
        postVowelBijoy = '';
      } else if (clusterUni === 'হ' && postVowelBijoy === 'y') {
        combinedBody = 'û';
        postVowelBijoy = '';
      } else if (clusterUni === 'হ' && postVowelBijoy === '„') {
        combinedBody = 'ü';
        postVowelBijoy = '';
      } else if (clusterUni === 'ন্ত' && postVowelBijoy === 'y') {
        combinedBody = 'š‘';
        postVowelBijoy = '';
      }

      // Bijoy order: [pre-vowel] + [cluster] + [reph ©] + [post-vowel]
      out += preVowelBijoy + combinedBody + (hasReph ? '©' : '') + postVowelBijoy;
      continue;
    }

    // Independent vowels, signs, punctuation
    if (UNICODE_TO_BIJOY_SINGLE[ch] !== undefined) {
      out += UNICODE_TO_BIJOY_SINGLE[ch];
    } else if (UNICODE_TO_BIJOY_PRE_VOWELS[ch] !== undefined) {
      out += UNICODE_TO_BIJOY_PRE_VOWELS[ch];
    } else if (UNICODE_TO_BIJOY_POST_VOWELS[ch] !== undefined) {
      out += UNICODE_TO_BIJOY_POST_VOWELS[ch];
    } else {
      out += ch;
    }
    i++;
  }

  return out;
}

function convertUnicodeClusterToBijoy(cluster: string): string {
  // Exact conjunct match first
  for (const [uniSeq, bijoySeq] of UNICODE_CONJUNCTS_SORTED) {
    if (cluster === uniSeq) return bijoySeq;
  }

  // Greedy match inside 3+ consonant clusters (e.g. স্ত্র, ক্ষ্য)
  let remaining = cluster;
  let result = '';

  while (remaining.length > 0) {
    let matched = false;
    for (const [uniSeq, bijoySeq] of UNICODE_CONJUNCTS_SORTED) {
      if (remaining.startsWith(uniSeq)) {
        result += bijoySeq;
        remaining = remaining.slice(uniSeq.length);
        matched = true;
        break;
      }
    }
    if (matched) continue;

    // Handle ্র (Ra-phala) and ্য (Ya-phala) suffixes
    if (remaining.startsWith('্র')) {
      result += '«';
      remaining = remaining.slice(2);
      continue;
    }
    if (remaining.startsWith('্য')) {
      result += '¨';
      remaining = remaining.slice(2);
      continue;
    }

    const first = remaining[0];
    result += UNICODE_TO_BIJOY_SINGLE[first] ?? first;
    remaining = remaining.slice(1);
  }

  return result;
}

export function convertText(
  text: string,
  mode: ConversionMode,
  options: ConversionOptions
): ConversionResult {
  if (!text) {
    return {
      output: '',
      detectedMode: 'ascii',
      stats: {
        charsProcessed: 0,
        englishTokensPreserved: 0,
        cleanupsApplied: 0,
      },
    };
  }

  const detectedMode = detectTextEncoding(text);
  let effectiveMode = mode;

  if (mode === 'auto-detect') {
    if (detectedMode === 'mojibake') {
      effectiveMode = 'repair-mojibake';
    } else if (detectedMode === 'unicode') {
      effectiveMode = 'unicode-to-bijoy';
    } else {
      effectiveMode = 'bijoy-to-unicode';
    }
  }

  if (effectiveMode === 'repair-mojibake') {
    const { output: repairedText, repaired } = repairMojibakeText(text);
    let finalOut = repairedText;
    let cleanups = repaired ? 1 : 0;

    if (options.autoCleaner) {
      const cleaned = cleanBanglaUnicode(finalOut);
      finalOut = cleaned.cleaned;
      cleanups += cleaned.fixes;
    }
    if (options.convertDigits) {
      finalOut = convertDigitsInText(finalOut, 'en-to-bn');
    }

    return {
      output: finalOut,
      detectedMode: 'mojibake',
      stats: {
        charsProcessed: text.length,
        englishTokensPreserved: 0,
        cleanupsApplied: cleanups,
      },
    };
  }

  // Smart Language Isolation: protect URLs, emails, and (in Unicode->Bijoy) English words
  let englishTokensPreserved = 0;
  const placeholders: string[] = [];

  let tokenized = text.replace(URL_OR_EMAIL_REGEX, (match) => {
    if (!options.keepEnglishIntact) return match;
    const token = `\uE010${placeholders.length}\uE011`;
    placeholders.push(match);
    englishTokensPreserved++;
    return token;
  });

  if (options.keepEnglishIntact && effectiveMode === 'unicode-to-bijoy') {
    // Isolate ASCII English words / alphanumeric identifiers inside Unicode Bangla text
    tokenized = tokenized.replace(
      /\b[A-Za-z][A-Za-z0-9._-]*\b/g,
      (match) => {
        const token = `\uE010${placeholders.length}\uE011`;
        placeholders.push(match);
        englishTokensPreserved++;
        return token;
      }
    );
  }

  // Split around placeholders so conversion never touches preserved tokens
  const parts = tokenized.split(/(\uE010\d+\uE011)/g);
  let converted = parts
    .map((part) => {
      const match = /^\uE010(\d+)\uE011$/.exec(part);
      if (match) {
        return placeholders[Number(match[1])];
      }
      if (effectiveMode === 'bijoy-to-unicode') {
        return convertBijoyChunkToUnicode(part, options.convertDigits);
      }
      return convertUnicodeChunkToBijoy(part, options.convertDigits);
    })
    .join('');

  let cleanupsApplied = 0;
  if (options.autoCleaner && effectiveMode === 'bijoy-to-unicode') {
    const cleaned = cleanBanglaUnicode(converted);
    converted = cleaned.cleaned;
    cleanupsApplied = cleaned.fixes;
  }

  return {
    output: converted,
    detectedMode,
    stats: {
      charsProcessed: text.length,
      englishTokensPreserved,
      cleanupsApplied,
    },
  };
}
