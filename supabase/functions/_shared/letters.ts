// Privacy request letters (pure TypeScript; the website shows the same text before drafting).
// Templates, not legal advice.

export type Law = "gdpr" | "ccpa" | "state" | "generic";

export interface LetterInput {
  law: Law;
  fullName: string;
  accountEmail: string;
  username?: string | null;
  siteName: string;
  siteDomain: string;
  region?: string | null; // state, for "state" letters
  followUp?: { originalDate: string } | null;
}

const EU = new Set(["AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE", "GR", "HU", "IE", "IT", "LV", "LT", "LU", "MT", "NL", "PL", "PT", "RO", "SK", "SI", "ES", "SE", "IS", "LI", "NO"]);
// US states with a comprehensive consumer privacy law that includes a deletion right (as of December 2026).
const STATE_LAWS: Record<string, string> = {
  CA: "the California Consumer Privacy Act (CCPA/CPRA)", VA: "the Virginia Consumer Data Protection Act", CO: "the Colorado Privacy Act",
  CT: "the Connecticut Data Privacy Act", UT: "the Utah Consumer Privacy Act", TX: "the Texas Data Privacy and Security Act",
  OR: "the Oregon Consumer Privacy Act", MT: "the Montana Consumer Data Privacy Act", IA: "the Iowa Consumer Data Protection Act",
  DE: "the Delaware Personal Data Privacy Act", NH: "the New Hampshire privacy law (SB 255)", NJ: "the New Jersey Data Privacy Act",
  TN: "the Tennessee Information Protection Act", MN: "the Minnesota Consumer Data Privacy Act", MD: "the Maryland Online Data Privacy Act",
  IN: "the Indiana Consumer Data Protection Act", KY: "the Kentucky Consumer Data Protection Act", NE: "the Nebraska Data Privacy Act",
  RI: "the Rhode Island Data Transparency and Privacy Protection Act",
};

export function isEu(country?: string | null): boolean {
  return EU.has((country ?? "").toUpperCase()) || (country ?? "").toUpperCase() === "GB";
}

/** The best law for where the user lives. */
export function lawFor(country?: string | null, region?: string | null): Law {
  if (isEu(country)) return "gdpr";
  if ((country ?? "").toUpperCase() === "US") {
    if ((region ?? "").toUpperCase() === "CA") return "ccpa";
    if (STATE_LAWS[(region ?? "").toUpperCase()]) return "state";
  }
  return "generic";
}

export function stateLawName(region?: string | null): string | null {
  return STATE_LAWS[(region ?? "").toUpperCase()] ?? null;
}

export function deadlineDays(law: Law): number {
  return law === "gdpr" ? 30 : 45;
}

export function letter(i: LetterInput): { subject: string; body: string } {
  const who = i.username && i.username !== i.accountEmail ? `${i.accountEmail} (username: ${i.username})` : i.accountEmail;
  const subjectBase = i.law === "gdpr" ? "Request for erasure under Article 17 GDPR"
    : i.law === "ccpa" ? "Request to delete personal information (CCPA/CPRA)"
    : i.law === "state" ? "Consumer request to delete personal data"
    : "Request to delete my account and personal data";
  const subject = `${i.followUp ? "Follow-up: " : ""}${subjectBase} - ${i.siteName}`;
  const legal = i.law === "gdpr"
    ? "under Article 17 of the General Data Protection Regulation (GDPR). Please confirm the erasure without undue delay and in any event within one month of receiving this request, as Article 12(3) requires. Please also tell any third parties you have shared my data with about this request (Article 19)."
    : i.law === "ccpa"
    ? "under the California Consumer Privacy Act, as amended by the CPRA (Cal. Civ. Code 1798.105). Please confirm receipt within 10 business days and complete the deletion within 45 days, and direct any service providers or contractors to delete my information as well."
    : i.law === "state"
    ? `under ${stateLawName(i.region) ?? "my state's consumer privacy law"}. Please complete the deletion within 45 days of receiving this request.`
    : "Although your company may not be required to do so by law where I live, I ask that you delete my data as a matter of good practice.";
  const intro = i.followUp
    ? `On ${i.followUp.originalDate} I asked ${i.siteName} to delete my account and personal data. I have not received a response, and the time allowed has passed. I repeat my request below.\n\n`
    : "";
  const body = `To the ${i.siteName} privacy team,

${intro}I request that you delete my account with ${i.siteName} (${i.siteDomain}) and all personal data you hold about me ${legal}

The account is registered to: ${who}

Please:
1. Delete the account and all personal data linked to it, including profile details, contact details, payment information, usage history and any copies held in backups as soon as they are cycled.
2. Stop any marketing to me and remove me from mailing lists.
3. Confirm in writing, to this email address, when the deletion is complete.

If you need to verify my identity, please tell me what you need, and only ask for information you already hold about me.

Thank you,
${i.fullName}
`;
  return { subject, body };
}
