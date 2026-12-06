// Les nombres en darija tunisienne, en toutes lettres : pour les phrases du studio, et plus tard pour la voix
// tunisienne (un prix ou une quantité se dit en mots, jamais en chiffres).

const UNITS = ["صفر", "واحد", "زوز", "ثلاثة", "أربعة", "خمسة", "ستّة", "سبعة", "ثمنية", "تسعة", "عشرة"];
const TEENS = ["حداش", "ثناش", "ثلطاش", "أربعطاش", "خمسطاش", "سطاش", "سبعطاش", "ثمنطاش", "تسعطاش"];
const TENS = ["", "", "عشرين", "ثلاثين", "أربعين", "خمسين", "ستّين", "سبعين", "ثمانين", "تسعين"];
/** Devant « مية » et « آلاف », la forme courte : ثلاث مية, خمس آلاف. */
const SHORT = ["", "", "", "ثلاث", "ربع", "خمس", "ست", "سبع", "ثمن", "تسع"];

/** « و » se colle au mot qui suit, comme on l'écrit : « خمسة وعشرين ». */
const and = (parts: string[]) => parts.filter(Boolean).join(" و");

function below100(n: number): string {
  if (n <= 10) return UNITS[n];
  if (n < 20) return TEENS[n - 11];
  const unit = n % 10;
  const tens = TENS[Math.floor(n / 10)];
  // Dans un nombre composé, 2 se dit « اثنين » : « اثنين وعشرين ».
  return unit ? and([unit === 2 ? "اثنين" : UNITS[unit], tens]) : tens;
}

function below1000(n: number): string {
  const hundreds = Math.floor(n / 100);
  const rest = n % 100;
  const head = hundreds === 0 ? "" : hundreds === 1 ? "مية" : hundreds === 2 ? "ميتين" : `${SHORT[hundreds]} مية`;
  return and([head, rest ? below100(rest) : ""]);
}

/** Un entier de 0 à 999 999 en darija : 2500 → « ألفين وخمس مية ». */
export function darjaNumber(n: number): string {
  if (!Number.isInteger(n) || n < 0 || n >= 1_000_000) throw new Error(`Nombre hors limites : ${n}`);
  if (n < 1000) return n === 0 ? UNITS[0] : below1000(n);
  const thousands = Math.floor(n / 1000);
  const rest = n % 1000;
  let head: string;
  if (thousands === 1) head = "ألف";
  else if (thousands === 2) head = "ألفين";
  else if (thousands <= 9) head = `${SHORT[thousands]} آلاف`;
  else if (thousands === 10) head = "عشرة آلاف";
  else head = `${below1000(thousands)} ألف`;
  return and([head, rest ? below1000(rest) : ""]);
}

/** Une quantité : « شكارة », « زوز شكاير », « خمسة شكاير », « عشرين شكارة » (singulier après 10). */
export function darjaCount(n: number, singular: string, plural: string): string {
  if (n === 1) return singular;
  if (n === 2) return `زوز ${plural}`;
  return `${darjaNumber(n)} ${n <= 10 ? plural : singular}`;
}

/** Un prix en millimes (1 dinar = 1 000 millimes) : 2500 → « دينارين وخمس مية مليم ». */
export function darjaPrice(millimes: number): string {
  const dinars = Math.floor(millimes / 1000);
  const rest = millimes % 1000;
  const head = dinars === 0 ? "" : dinars === 1 ? "دينار" : dinars === 2 ? "دينارين" : `${darjaNumber(dinars)} ${dinars <= 10 ? "دينارات" : "دينار"}`;
  const tail = rest ? `${darjaNumber(rest)} مليم` : "";
  return and([head, tail]) || "بلاش";
}
