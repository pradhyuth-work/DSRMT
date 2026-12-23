/** Bill numbers compared without spaces, dashes or slashes, so "528", "mtr528" and "MTR-528" all find "MTR 528". */
export const billKey = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/** The runs of letters and of digits in a typed bill number ("mtr-528" → ["mtr", "528"]), for a database lookup that ignores separators. */
export const billTokens = (s: string): string[] => s.toLowerCase().match(/[a-z]+|[0-9]+/g) ?? [];
