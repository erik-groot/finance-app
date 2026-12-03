// Byte -> text decoding for bank exports.
// Rabobank CSVs are usually Latin-1 (really Windows-1252), the investment export is UTF-8 with a BOM,
// CAMT.053 is UTF-8. Strategy: honour a BOM; otherwise try strict UTF-8 and fall back to Windows-1252
// (a superset of Latin-1 for printable characters, and what the WHATWG 'latin1' label decodes as).

export type TextEncodingName = 'utf-8' | 'utf-16le' | 'utf-16be' | 'windows-1252';

export interface DecodedText {
  text: string;
  encoding: TextEncodingName;
}

export function decodeText(bytes: Uint8Array): DecodedText {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return { text: new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes.subarray(3)), encoding: 'utf-8' };
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return { text: new TextDecoder('utf-16le', { ignoreBOM: true }).decode(bytes.subarray(2)), encoding: 'utf-16le' };
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return { text: new TextDecoder('utf-16be', { ignoreBOM: true }).decode(bytes.subarray(2)), encoding: 'utf-16be' };
  }
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), encoding: 'utf-8' };
  } catch {
    return { text: new TextDecoder('windows-1252').decode(bytes), encoding: 'windows-1252' };
  }
}

/**
 * Recognises common non-text uploads (Excel, PDF, ZIP, other binary data) so the user gets a useful
 * Dutch message instead of "unknown format". Returns null when the bytes look like text.
 */
export function describeBinary(bytes: Uint8Array): string | null {
  const startsWith = (...sig: number[]) => sig.every((b, i) => bytes[i] === b);
  if (startsWith(0x50, 0x4b, 0x03, 0x04)) {
    return 'Dit is een Excel- of ZIP-bestand. Exporteer de gegevens bij de bank als CSV of CAMT.053 (XML) en importeer dat bestand.';
  }
  if (startsWith(0xd0, 0xcf, 0x11, 0xe0)) {
    return 'Dit is een (oud) Excel-bestand. Exporteer de gegevens bij de bank als CSV of CAMT.053 (XML) en importeer dat bestand.';
  }
  if (startsWith(0x25, 0x50, 0x44, 0x46)) {
    return 'Dit is een PDF-bestand. Exporteer de gegevens bij de bank als CSV of CAMT.053 (XML) en importeer dat bestand.';
  }
  const utf16 = startsWith(0xff, 0xfe) || startsWith(0xfe, 0xff);
  if (!utf16) {
    const end = Math.min(bytes.length, 4096);
    for (let i = 0; i < end; i++) {
      if (bytes[i] === 0) return 'Dit bestand bevat binaire gegevens en is geen CSV- of XML-export.';
    }
  }
  return null;
}
