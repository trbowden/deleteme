import { Bell } from "lucide-react";
import { Link } from "react-router-dom";
import { formatDistanceToNow } from "date-fns";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import { supabase, useRows, useSave } from "@/hooks/useDb";
import { cn } from "@/lib/utils";

interface Note { id: string; title: string; body: string; link: string | null; created_at: string; read_at: string | null }

export function NotificationsBell({ dark }: { dark?: boolean }) {
  const q = useRows<Note[]>(["notifications"], () => supabase.from("notifications").select("id,title,body,link,created_at,read_at").order("created_at", { ascending: false }).limit(30));
  const unread = (q.data ?? []).filter((n) => !n.read_at).length;
  const markAll = useSave(async () => {
    await supabase.from("notifications").update({ read_at: new Date().toISOString() }).is("read_at", null);
  }, ["notifications"]);
  return (
    <Popover onOpenChange={(o) => !o && unread && markAll.mutate(undefined)}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="icon" className={cn("relative", dark && "text-sidebar-foreground hover:bg-sidebar-accent")} aria-label={`Notifications${unread ? `, ${unread} unread` : ""}`}>
          <Bell className="h-4 w-4" />
          {unread > 0 && <span className="absolute right-1 top-1 rounded-full bg-destructive px-1 text-[10px] leading-4 text-destructive-foreground">{unread}</span>}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 p-0">
        <div className="border-b px-3 py-2 text-sm font-medium">Notifications</div>
        <div className="max-h-96 overflow-y-auto">
          {!q.data?.length && <p className="p-3 text-sm text-muted-foreground">Nothing yet.</p>}
          {q.data?.map((n) => (
            <div key={n.id} className={cn("border-b px-3 py-2 text-sm", !n.read_at && "bg-accent/40")}>
              <div className="font-medium">{n.link ? <Link to={n.link} className="hover:underline">{n.title}</Link> : n.title}</div>
              <div className="text-muted-foreground">{n.body}</div>
              <div className="mt-1 text-xs text-muted-foreground">{formatDistanceToNow(new Date(n.created_at), { addSuffix: true })}</div>
            </div>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}
