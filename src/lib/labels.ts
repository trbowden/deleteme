export const STATUS: Record<string, { label: string; tone: string }> = {
  new: { label: "New", tone: "bg-slate-100 text-slate-800" },
  reviewed: { label: "Reviewed", tone: "bg-slate-100 text-slate-800" },
  queued: { label: "Queued", tone: "bg-blue-100 text-blue-900" },
  in_progress: { label: "In progress", tone: "bg-blue-100 text-blue-900" },
  needs_you: { label: "Needs you", tone: "bg-amber-100 text-amber-900" },
  request_sent: { label: "Request sent", tone: "bg-violet-100 text-violet-900" },
  done: { label: "Done", tone: "bg-emerald-100 text-emerald-900" },
  deactivated: { label: "Deactivated, not deleted", tone: "bg-emerald-50 text-emerald-900" },
  failed: { label: "Failed", tone: "bg-red-100 text-red-900" },
  not_possible: { label: "Not possible", tone: "bg-red-50 text-red-900" },
  ignored: { label: "Ignored", tone: "bg-slate-50 text-slate-500" },
  site_gone: { label: "Removed (site gone)", tone: "bg-slate-50 text-slate-500" },
};

export const ACTIONS: Record<string, { label: string; help: string }> = {
  undecided: { label: "Not decided", help: "Pick what should happen to this account." },
  keep_secure: { label: "Keep and secure", help: "Keep the account, change a leaked or reused password, and turn on two-step sign-in." },
  remove_data: { label: "Remove my data", help: "Keep the account but remove your address, phone, cards and other personal details." },
  delete: { label: "Delete the account", help: "Download your data if you want it, remove cards, then delete the account for good." },
  ignore: { label: "Ignore", help: "Leave this account as it is and stop warning about it." },
};

export const DIFFICULTY: Record<string, string> = {
  easy: "Easy", medium: "Medium", hard: "Hard", limited: "Limited", impossible: "Impossible",
};

export const JOBS: Record<string, { label: string; help: string }> = {
  security_scan: { label: "Security scan", help: "Re-checks every saved password for leaks and, with your key, your email addresses for breaches." },
  import_reminder: { label: "Import reminder", help: "Reminds you to export a fresh password file from each Google account." },
  action_queue: { label: "Action queue", help: "Works through accounts you queued: automated steps for sites you approved, guided steps for the rest." },
  deadline_check: { label: "Deadline check", help: "Watches privacy request deadlines and tells you when one passes." },
  gmail_discovery: { label: "Find accounts in your email", help: "Looks through sign-up and receipt emails in your connected mailboxes for accounts you never saved a password for." },
};
