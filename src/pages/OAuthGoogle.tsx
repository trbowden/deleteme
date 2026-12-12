// Google sends people here after they allow (or decline) Gmail access. We pass the one-time code to the
// google function, which saves the connection, then go to the Google accounts page with the result.
import { useEffect, useRef } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Loader2 } from "lucide-react";
import { fn } from "@/integrations/supabase/client";

export default function OAuthGoogle({ provider = "google" }: { provider?: "google" | "microsoft" }) {
  const [params] = useSearchParams();
  const nav = useNavigate();
  const started = useRef(false); // the code works once: never send it twice

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const body: Record<string, string> = { action: provider === "microsoft" ? "oauth_return_microsoft" : "oauth_return" };
    for (const k of ["code", "state", "error"]) {
      const v = params.get(k);
      if (v) body[k] = v;
    }
    fn<{ result: string }>("google", body)
      .then((r) => nav(`/email-accounts?${r.result}`, { replace: true }))
      .catch(() => nav("/email-accounts?gmail=failed", { replace: true }));
  }, [params, nav, provider]);

  return (
    <div className="flex min-h-screen items-center justify-center gap-2 text-sm text-muted-foreground">
      <Loader2 className="h-4 w-4 animate-spin" /> Finishing your mailbox connection…
    </div>
  );
}
