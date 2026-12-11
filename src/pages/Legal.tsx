// Terms of Service and Privacy Policy. DRAFT text for Tim's lawyer to review before launch:
// the operator's legal name and address are placeholders until Tim decides (spec "Still open").
import { Link } from "react-router-dom";

const OPERATOR = "[Operator legal name]";

export function Legal({ page }: { page: "terms" | "privacy" }) {
  return (
    <div className="mx-auto max-w-3xl p-6 md:p-10">
      <Link to="/" className="text-sm font-semibold text-primary">BEraced</Link>
      <p className="mt-4 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm">Draft for review. Not yet in force.</p>
      {page === "terms" ? <Terms /> : <Privacy />}
    </div>
  );
}

function Terms() {
  return (
    <article className="prose prose-sm mt-6 max-w-none">
      <h1>Terms of Service</h1>
      <p>BEraced is operated by {OPERATOR} ("we"). By creating an account you agree to these terms.</p>
      <h2>What BEraced does</h2>
      <p>BEraced helps you find your online accounts, check them for security problems, and remove your personal data or close accounts you no longer want. It acts only on accounts that belong to you, and only on your instructions.</p>
      <h2>Your authorization</h2>
      <p>When you approve an action for a site, you authorize BEraced to sign in to your account on that site, as your agent, to carry out that action. You confirm that the account is yours. Deleting an account is usually permanent; BEraced asks you to type the site's name to confirm each deletion.</p>
      <h2>Other websites' rules</h2>
      <p>Some websites' terms forbid automated sign-ins. A site may lock, flag or limit an account that BEraced signs in to. BEraced warns you before the first automated run on each site; you decide whether to proceed or use the guided steps instead.</p>
      <h2>No guarantee</h2>
      <p>Websites change without notice, and some refuse to delete data. BEraced shows the evidence it has for each result but cannot guarantee that a third party has deleted your data. Privacy request letters are templates, not legal advice.</p>
      <h2>Plans and payment</h2>
      <p>Paid plans renew automatically until cancelled in Plan &amp; billing. Cancelling keeps paid features until the end of the period you paid for. Have I Been Pwned breach checks use your own key, billed to you by Have I Been Pwned.</p>
      <h2>Closing your BEraced account</h2>
      <p>You can delete your BEraced account at any time in Settings. We then delete your stored passwords, inventory and history.</p>
    </article>
  );
}

function Privacy() {
  return (
    <article className="prose prose-sm mt-6 max-w-none">
      <h1>Privacy Policy</h1>
      <p>{OPERATOR} runs BEraced. This policy explains what we store and why.</p>
      <h2>What we store</h2>
      <ul>
        <li>Your name, email address, country and state, to run your account and choose the right privacy-law letters.</li>
        <li>The passwords you import, encrypted with a key unique to you (AES-256-GCM). That key is itself encrypted with a master key kept outside our database.</li>
        <li>Your list of accounts, their security results, the actions you choose, and a log of everything BEraced did.</li>
        <li>If you connect Gmail: a token that lets BEraced read sign-up and receipt emails to find accounts, and save letters as drafts. BEraced never sends email from your Gmail on its own.</li>
      </ul>
      <h2>What leaves our servers</h2>
      <ul>
        <li>The first 5 characters of a hash of each password go to Have I Been Pwned's Pwned Passwords service; your password never does.</li>
        <li>With your own key, your email addresses go to Have I Been Pwned to look up breaches.</li>
        <li>A password is only ever typed into the sign-in page of the site it belongs to, during a run you approved.</li>
        <li>When BEraced's assistant works a site for you (a watched run you started), the page's address, visible text and a screenshot go to Anthropic's Claude to choose the next step, and the site's name to write how-to guides. Your passwords are never sent: our robot types them itself, only on that site's own pages. Anthropic does not train on this data.</li>
        <li>To check whether a site still exists, BEraced loads its home page and looks up its domain name with Cloudflare's DNS service and the Internet Archive. Only the site's address is sent, never your details.</li>
        <li>Payments are handled by Stripe; emails by Resend; optional texts by Twilio.</li>
      </ul>
      <p>We do not sell your data or use it for advertising. Every time a password is used or shown, it is recorded in your Activity log.</p>
      <h2>Your rights</h2>
      <p>You can export or delete your data at any time from Settings, or email us. Google user data obtained through Gmail access is used only to provide BEraced's features and follows the Google API Services User Data Policy, including its Limited Use requirements.</p>
    </article>
  );
}
