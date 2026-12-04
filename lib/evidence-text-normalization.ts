// Offsets are UTF-16 offsets into the retained, unmodified page text. A
// replacement can change length; it never changes the quotation source.
export type TextMapping = { normalizedStart: number; normalizedEnd: number; rawStart: number; rawEnd: number };
type Unit = { text: string; start: number; end: number };

function chineseNumber(value: string): number | null {
  if (/^\d+$/.test(value)) return Number(value);
  const digits = "零一二三四五六七八九";
  if (value === "两") return 2;
  if (value.length === 1 && digits.includes(value)) return digits.indexOf(value);
  if (/^[一二三四五]?十[一二三四五六七八九]?$/.test(value)) {
    const [first, last] = value.split("十");
    return (first ? digits.indexOf(first) : 1) * 10 + (last ? digits.indexOf(last) : 0);
  }
  return null;
}

export function normalizeEvidenceText(raw: string) {
  let units: Unit[] = [];
  let offset = 0;
  for (const char of raw) {
    const text = /[！-～\u3000]/u.test(char) ? char.normalize("NFKC") : char;
    for (const part of text) units.push({ text: part, start: offset, end: offset + char.length });
    offset += char.length;
  }
  const initial = units.map((unit) => unit.text).join("");
  const timePattern = /(凌晨|早上|上午|中午|下午|傍晚|晚上)?([零一二两三四五六七八九十\d]{1,3})[点时](半|[零一二三四五六七八九十\d]{1,3}分?)?/g;
  const replacements: { start: number; end: number; text: string }[] = [];
  for (const match of initial.matchAll(timePattern)) {
    let hour = chineseNumber(match[2]);
    const minute = match[3] === "半" ? 30 : match[3] ? chineseNumber(match[3].replace(/分$/, "")) : 0;
    if (hour === null || minute === null || hour > 23 || minute > 59) continue;
    if (match[1] && hour > 12) continue;
    if (/上午|早上|傍晚/.test(match[1] ?? "") && hour === 12) continue;
    if (/下午|傍晚|晚上/.test(match[1] ?? "") && hour < 12) hour += 12;
    if (/凌晨|晚上/.test(match[1] ?? "") && hour === 12) hour = 0;
    if (match[1] === "中午" && hour < 11) continue;
    replacements.push({ start: match.index, end: match.index + match[0].length, text: `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}` });
  }
  // A single pass bounds work even for a page repeating many time expressions.
  const translated: Unit[] = [];
  let cursor = 0, replacementIndex = 0;
  for (let index = 0; index < units.length;) {
    const replacement = replacements[replacementIndex];
    if (!replacement || cursor !== replacement.start) {
      translated.push(units[index]); cursor += units[index].text.length; index += 1; continue;
    }
    const start = units[index].start;
    let end = units[index].end;
    while (index < units.length && cursor < replacement.end) {
      end = units[index].end; cursor += units[index].text.length; index += 1;
    }
    translated.push(...[...replacement.text].map((text) => ({ text, start, end })));
    replacementIndex += 1;
  }
  units = translated;
  const mapping: TextMapping[] = [];
  offset = 0;
  for (const unit of units) {
    const previous = mapping.at(-1);
    if (previous && previous.rawEnd === unit.start &&
      previous.normalizedEnd - previous.normalizedStart === previous.rawEnd - previous.rawStart &&
      unit.text.length === unit.end - unit.start) {
      previous.normalizedEnd += unit.text.length; previous.rawEnd = unit.end;
    } else if (previous && previous.rawStart === unit.start && previous.rawEnd === unit.end) {
      previous.normalizedEnd += unit.text.length;
    } else mapping.push({ normalizedStart: offset, normalizedEnd: offset + unit.text.length, rawStart: unit.start, rawEnd: unit.end });
    offset += unit.text.length;
  }
  return { raw, text: units.map((unit) => unit.text).join(""), mapping };
}

export function rawSpan(mapping: TextMapping[], start: number, end: number) {
  const first = mapping.find((part) => part.normalizedEnd > start);
  const last = [...mapping].reverse().find((part) => part.normalizedStart < end);
  if (!first || !last) return null;
  const exactStart = first.normalizedEnd - first.normalizedStart === first.rawEnd - first.rawStart;
  const exactEnd = last.normalizedEnd - last.normalizedStart === last.rawEnd - last.rawStart;
  return { start: exactStart ? first.rawStart + start - first.normalizedStart : first.rawStart,
    end: exactEnd ? last.rawStart + end - last.normalizedStart : last.rawEnd };
}

export function openingTextForDate(raw: string, date?: string) {
  const normalized = normalizeEvidenceText(raw);
  const windows: { from: string; until: string; text: string }[] = [];
  let unresolvedSeason = false;
  const selected: string[] = [];
  for (const line of normalized.text.split("\n")) {
    if (!/淡季|旺季/.test(line)) { selected.push(line); continue; }
    const match = line.match(/^(?:淡季|旺季)\s*\(?\s*(20\d{2})[-/年](\d{1,2})[-/月](\d{1,2})日?\s*(?:至|到|—|–|~|-|to)\s*(20\d{2})[-/年](\d{1,2})[-/月](\d{1,2})日?\s*\)?\s*[:：]?\s*(.+)$/i);
    if (!match) { unresolvedSeason = true; selected.push(line); continue; }
    const from = `${match[1]}-${match[2].padStart(2, "0")}-${match[3].padStart(2, "0")}`;
    const until = `${match[4]}-${match[5].padStart(2, "0")}-${match[6].padStart(2, "0")}`;
    const valid = [from, until].every((value) => { const day = new Date(`${value}T00:00:00Z`); return Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === value; });
    if (!valid || from > until) { unresolvedSeason = true; selected.push(line); continue; }
    windows.push({ from, until, text: match[7] });
  }
  const matching = date ? windows.filter((window) => window.from <= date && window.until >= date) : [];
  if (windows.length && matching.length === 1 && !unresolvedSeason) selected.push(matching[0].text);
  else if (windows.length) unresolvedSeason = true;
  return { ...normalized, selectedText: selected.join("\n"), windows, season: !unresolvedSeason && matching.length === 1 ? matching[0] : null, unresolvedSeason };
}
