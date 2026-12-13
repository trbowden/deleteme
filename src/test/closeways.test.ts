import { describe, expect, it } from "vitest";
import { closeLinks, findCloseWays, type PageState } from "../../runner/src/signin";

const page = (p: Partial<PageState>): PageState => ({
  url: "https://shop.com/", user: null, pass: null, submit: null, next: null, signInLinks: [], cookie: null,
  signOut: false, codeField: false, captcha: false, errorText: "", bodyText: "", links: [], ...p,
});

describe("a way to close from public pages", () => {
  it("opens help and privacy pages on the site only, never sign-out links", () => {
    const home = page({ links: [
      { href: "https://shop.com/privacy-policy", text: "Privacy Policy" },
      { href: "https://help.shop.com/delete-account", text: "How do I delete my account?" },
      { href: "https://evil.io/privacy", text: "Privacy" },
      { href: "https://shop.com/logout?delete=1", text: "Log out" },
      { href: "https://shop.com/cart", text: "Cart" },
    ] });
    expect(closeLinks(home, "shop.com")).toEqual(["https://help.shop.com/delete-account", "https://shop.com/privacy-policy"]);
  });

  it("finds the help page, the request form, the privacy email and the change-password page", () => {
    const pages = [
      page({ links: [{ href: "https://shop.com/privacy", text: "Privacy Notice" }, { href: "https://shop.com/account/password", text: "Change your password" }] }),
      page({ url: "https://shop.com/privacy", bodyText: "privacy notice ... contact privacy@shop.com or support@shop.com, or our dpo at dpo@parentco.com",
        links: [
          { href: "https://privacyportal.onetrust.com/webform/abc", text: "Submit a privacy request" },
          { href: "https://shop.com/help/close-account", text: "Close your account" },
          { href: "mailto:privacy@shop.com", text: "privacy@shop.com" },
        ] }),
    ];
    const w = findCloseWays(pages, "shop.com");
    expect(w.help_page).toBe("https://shop.com/help/close-account");
    expect(w.privacy_form).toBe("https://privacyportal.onetrust.com/webform/abc");
    expect(w.privacy_email).toBe("privacy@shop.com");
    expect(w.privacy_url).toBe("https://shop.com/privacy");
    expect(w.change_password).toBe("https://shop.com/account/password");
  });

  it("ignores forms on unknown sites and mailboxes that aren't for privacy", () => {
    const w = findCloseWays([page({ bodyText: "write to jobs@shop.com", links: [{ href: "https://evil.io/form", text: "Your privacy choices" }] })], "shop.com");
    expect(w.privacy_form).toBe("");
    expect(w.privacy_email).toBe("");
  });
});
