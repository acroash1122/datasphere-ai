import { describe, it, expect, vi } from 'vitest';
import { toCSV, escapeCSV, downloadCSV, csvFilename } from '../lib/csv';

describe('escapeCSV (RFC 4180)', () => {
  it('leaves plain values alone', () => {
    expect(escapeCSV('East')).toBe('East');
    expect(escapeCSV(42)).toBe('42');
    expect(escapeCSV(-12.5)).toBe('-12.5');
    expect(escapeCSV('-12.5')).toBe('-12.5');
    expect(escapeCSV(true)).toBe('true');
  });

  it('quotes commas, quotes and line breaks and doubles inner quotes', () => {
    expect(escapeCSV('Smith, John')).toBe('"Smith, John"');
    expect(escapeCSV('say "hi"')).toBe('"say ""hi"""');
    expect(escapeCSV('line1\nline2')).toBe('"line1\nline2"');
    expect(escapeCSV('a\r\nb')).toBe('"a\r\nb"');
  });

  it('writes null/undefined as empty fields', () => {
    expect(escapeCSV(null)).toBe('');
    expect(escapeCSV(undefined)).toBe('');
  });

  it('neutralises spreadsheet formulas (CSV injection)', () => {
    expect(escapeCSV('=HYPERLINK("http://x")')).toBe('"\'=HYPERLINK(""http://x"")"');
    expect(escapeCSV('+1+2')).toBe("'+1+2");
    expect(escapeCSV('-2+3')).toBe("'-2+3");
    expect(escapeCSV('@SUM(A1)')).toBe("'@SUM(A1)");
  });
});

describe('toCSV', () => {
  it('writes a header row and CRLF-terminated records in column order', () => {
    const columns = [{ name: 'region', kind: 'text' }, { name: 'revenue', kind: 'number' }];
    const rows = [['East', 390], ['North, Upper', null]];
    expect(toCSV(columns, rows)).toBe('region,revenue\r\nEast,390\r\n"North, Upper",\r\n');
  });

  it('handles an empty result', () => {
    expect(toCSV([{ name: 'a' }], [])).toBe('a\r\n');
  });
});

// jsdom's Blob has no .text(); read it the old way.
const readBlob = blob => new Promise(resolve => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result);
  reader.readAsText(blob);
});

describe('downloadCSV', () => {
  it('creates a CSV blob and clicks a download link', async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const blob = downloadCSV('report', [{ name: 'a' }], [[1]]);
    expect(blob.type).toBe('text/csv;charset=utf-8');
    // FileReader strips the UTF-8 BOM when decoding; its 3 bytes still count in size.
    expect(await readBlob(blob)).toBe('a\r\n1\r\n');
    expect(blob.size).toBe(3 + 'a\r\n1\r\n'.length);
    expect(click).toHaveBeenCalledTimes(1);
    click.mockRestore();
  });

  it('builds safe file names', () => {
    expect(csvFilename('Revenue by region?')).toBe('revenue-by-region.csv');
    expect(csvFilename('')).toBe('datasphere-results.csv');
  });
});
