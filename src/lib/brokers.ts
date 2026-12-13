/**
 * People-search sites (data brokers) and their own opt-out pages (checked 2026-12-13). BEraced never
 * submits these: the user does, since each asks for their name and sometimes a confirmation email.
 */
export interface Broker { id: string; name: string; url: string; note: string; covers?: string }

export const BROKERS: Broker[] = [
  { id: "peopleconnect", name: "PeopleConnect", url: "https://suppression.peopleconnect.us/login", note: "One request covers several sites.", covers: "Intelius, Instant Checkmate, TruthFinder, US Search, ZabaSearch" },
  { id: "spokeo", name: "Spokeo", url: "https://www.spokeo.com/optout", note: "Find your listing, paste its address, confirm by email." },
  { id: "whitepages", name: "Whitepages", url: "https://www.whitepages.com/suppression_requests", note: "Paste your listing's address; they call to confirm." },
  { id: "beenverified", name: "BeenVerified", url: "https://www.beenverified.com/app/optout/search", note: "Search for yourself, pick your listing, confirm by email." },
  { id: "radaris", name: "Radaris", url: "https://radaris.com/control-privacy", note: "Search for yourself and ask for the listing to be removed." },
  { id: "mylife", name: "MyLife", url: "https://www.mylife.com/privacyrequest", note: "Fill in the privacy request form." },
  { id: "fastpeoplesearch", name: "FastPeopleSearch", url: "https://www.fastpeoplesearch.com/removal", note: "Find your record and remove it." },
  { id: "truepeoplesearch", name: "TruePeopleSearch", url: "https://www.truepeoplesearch.com/removal", note: "Find your record and remove it." },
  { id: "searchpeoplefree", name: "SearchPeopleFree", url: "https://www.searchpeoplefree.com/opt-out", note: "Find your record and remove it." },
  { id: "thatsthem", name: "That's Them", url: "https://thatsthem.com/optout", note: "Fill in the opt-out form." },
  { id: "checkpeople", name: "CheckPeople", url: "https://checkpeople.com/opt-out", note: "Fill in the opt-out form." },
  { id: "acxiom", name: "Acxiom", url: "https://www.acxiom.com/optout/", note: "A marketing data company: opt out of its lists." },
];

/** California's Delete Request and Opt-out Platform: one request reaches every registered data broker. */
export const CALIFORNIA_DROP = "https://privacy.ca.gov/drop/";

/** Listings often come back, so BEraced suggests checking again after this many days. */
export const RECHECK_DAYS = 90;
