/**
 * RFC 4180 delimited text (RX-16): quoted fields, doubled quotes, CRLF or
 * LF; a UTF-8 BOM is dropped; blank lines are kept as empty rows. The
 * delimiter (`,`, `;` or tab) is guessed from the first lines when not given.
 */

const DELIMITERS = [',', ';', '\t'] as const;

/** The delimiter of the first lines: the one that splits every line most often. */
function guessDelimiter(text: string): string {
  const head = text.split(/\r?\n/, 5).filter((l) => l.trim() !== '');
  const leastSplits = (d: string) =>
    Math.min(...head.map((l) => l.split(d).length - 1));
  let best: string = ',';
  let bestScore = 0;
  for (const d of DELIMITERS) {
    const score = leastSplits(d);
    if (score > bestScore) [best, bestScore] = [d, score];
  }
  return best;
}

const isLineEnd = (c: string) => c === '\n' || c === '\r';

/** A one-pass reader: each character moves the field, row or quote state. */
class DelimitedReader {
  private readonly rows: string[][] = [];
  private row: string[] = [];
  private field = '';
  private quoted = false;
  private i = 0;

  constructor(
    private readonly s: string,
    private readonly delimiter: string,
  ) {}

  read(): string[][] {
    for (; this.i < this.s.length; this.i++) this.step(this.s[this.i]);
    if (this.field !== '' || this.row.length) this.endLine();
    return this.rows;
  }

  private next(): string | undefined {
    return this.s[this.i + 1];
  }

  private step(c: string): void {
    if (this.quoted) this.inQuotes(c);
    else this.outside(c);
  }

  private inQuotes(c: string): void {
    if (c !== '"') {
      this.field += c;
    } else if (this.next() === '"') {
      this.field += '"';
      this.i++;
    } else {
      this.quoted = false;
    }
  }

  private outside(c: string): void {
    if (c === '"' && this.field === '') this.quoted = true;
    else if (c === this.delimiter) this.endField();
    else if (isLineEnd(c)) this.lineBreak(c);
    else this.field += c;
  }

  private lineBreak(c: string): void {
    if (c === '\r' && this.next() === '\n') this.i++;
    this.endLine();
  }

  private endField(): void {
    this.row.push(this.field);
    this.field = '';
  }

  private endLine(): void {
    this.endField();
    this.rows.push(this.row);
    this.row = [];
  }
}

/** RFC 4180 delimited text as rows of cells. */
export function parseDelimited(input: string, delimiter?: string): string[][] {
  const s = input.replace(/^﻿/, '');
  return new DelimitedReader(s, delimiter ?? guessDelimiter(s)).read();
}
