// After a test notification: "Did you see it?" and, if not, step-by-step help for this computer.
import { useState } from "react";
import { CheckCircle2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { browserName } from "@/lib/push";

export function PushTestHelp({ onClose }: { onClose: () => void }) {
  const [answer, setAnswer] = useState<"yes" | "no" | null>(null);
  const browser = browserName();
  const mac = /Mac/.test(navigator.platform) || /Mac OS X/.test(navigator.userAgent);

  if (answer === "yes") {
    return (
      <div className="flex items-center gap-2 rounded-md border bg-green-50 p-3 text-sm">
        <CheckCircle2 className="h-4 w-4 text-green-600" /> All set. Real alerts will look just like that.
        <Button size="sm" variant="ghost" className="ml-auto" onClick={onClose}>Close</Button>
      </div>
    );
  }

  return (
    <div className="space-y-3 rounded-md border bg-muted/40 p-3 text-sm">
      {answer === null && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium">Did a notice titled "Test from DeleteMe" pop up?</span>
          <Button size="sm" onClick={() => setAnswer("yes")}>Yes, I saw it</Button>
          <Button size="sm" variant="outline" onClick={() => setAnswer("no")}>No, nothing appeared</Button>
        </div>
      )}
      {answer === "no" && (
        <div className="space-y-2">
          <div className="font-medium">Let's find what's blocking it. Check these in order, then send another test:</div>
          <ol className="list-decimal space-y-1 pl-5">
            {mac ? (
              <>
                <li>Open the Apple menu, then <b>System Settings</b>, then <b>Notifications</b>.</li>
                <li>Find <b>{browser}</b> in the list and click it. Turn on <b>Allow notifications</b>, and set the style to <b>Banners</b> or <b>Alerts</b> (not None).</li>
                <li>Check <b>Focus</b> isn't on: click the Control Center icon at the top right of the screen (two small switches). If Do Not Disturb or another Focus is highlighted, click it to turn it off.</li>
              </>
            ) : (
              <>
                <li>Open <b>Start</b>, then <b>Settings</b>, then <b>System</b>, then <b>Notifications</b>.</li>
                <li>Make sure <b>Notifications</b> is on at the top, and that <b>{browser}</b> is switched on in the list below.</li>
                <li>Make sure <b>Do not disturb</b> is off (same page, near the top).</li>
              </>
            )}
            <li>In {browser}, click the icon just left of the web address (a lock or two sliders), and make sure <b>Notifications</b> is set to <b>Allow</b>.</li>
            <li>Look in the notification list too: on a Mac click the date and time at the top right; on Windows click the date and time at the bottom right. A notice that arrived while you were busy may be waiting there.</li>
          </ol>
          <Button size="sm" variant="ghost" onClick={onClose}>Close</Button>
        </div>
      )}
    </div>
  );
}
