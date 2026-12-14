// Sites the robot doesn't sign in to on its own (Tim, 2026-12-12): banks,
// brokers, card and loan companies, payment apps and government sites. An unknown sign-in there can
// freeze the account or start a fraud check. The user can still start a check on the account's page.
// Pure TypeScript, shared by the website and functions.

const DOMAINS = [
  "wellsfargo.com", "chase.com", "bankofamerica.com", "citi.com", "citibank.com", "usbank.com", "pnc.com", "truist.com", "capitalone.com",
  "americanexpress.com", "discover.com", "synchrony.com", "barclays.com", "barclaycardus.com", "ally.com", "sofi.com", "navyfederal.org",
  "usaa.com", "tdbank.com", "td.com", "hsbc.com", "santander.com", "schwab.com", "fidelity.com", "vanguard.com", "etrade.com", "robinhood.com",
  "merrilledge.com", "ml.com", "morganstanley.com", "edwardjones.com", "ameritrade.com", "interactivebrokers.com", "coinbase.com", "kraken.com",
  "paypal.com", "venmo.com", "zellepay.com", "cash.app", "wise.com", "salliemae.com", "navient.com", "nelnet.com", "mohela.com", "studentaid.gov",
  "experian.com", "equifax.com", "transunion.com", "creditkarma.com", "intuit.com", "turbotax.com", "hrblock.com", "mint.com",
  "mtb.com", "bbt.com", "suntrust.com", "regions.com", "keybank.com", "citizensbank.com", "fifththird.com", "huntington.com", "firstrepublic.com",
  "amex.com", "mastercard.com", "visa.com", "fidelityinvestments.com", "principal.com", "prudential.com", "metlife.com", "tiaa.org",
];
const WORDS = /(^|[.-])(bank|banking|credit ?union|fcu|cu|mortgage|loans?|invest|investing|brokerage|securities|wealth|retirement|401k|ira|annuity|insurance)([.-]|$)/i;
const GOV = /\.(gov|mil)(\.[a-z]{2})?$|\.gov\.[a-z]{2,3}$|(^|\.)(gc\.ca|gov\.uk|europa\.eu)$/i;

export function isSensitiveSite(domain: string, name = ""): boolean {
  const d = domain.toLowerCase().replace(/^www\./, "");
  if (GOV.test(d)) return true;
  if (DOMAINS.some((x) => d === x || d.endsWith(`.${x}`))) return true;
  const label = d.split(".").slice(0, -1).join(".");
  return WORDS.test(label) || /(fcu|creditunion)$/.test(label.split(".").pop() ?? "") || /\b(bank|credit union|brokerage|mortgage)\b/i.test(name);
}

// Email and Apple ID accounts (Tim, 2026-12-14): Google, Apple and Microsoft block robot sign-ins and can warn the
// user about a suspicious sign-in. BEraced reaches these mailboxes through the Email accounts page instead.
const EMAIL_PROVIDERS = [
  "google.com", "gmail.com", "apple.com", "icloud.com", "me.com", "mac.com", "microsoft.com", "microsoftonline.com", "live.com",
  "outlook.com", "hotmail.com", "msn.com", "yahoo.com", "aol.com", "proton.me", "protonmail.com",
];

export function isEmailProvider(domain: string): boolean {
  const d = domain.toLowerCase().replace(/^www\./, "");
  return EMAIL_PROVIDERS.some((x) => d === x || d.endsWith(`.${x}`));
}

/** Left out of automatic sign-in checks: the user starts these from the account's page. */
export const skipAutoCheck = (domain: string, name = "") => isSensitiveSite(domain, name) || isEmailProvider(domain);
