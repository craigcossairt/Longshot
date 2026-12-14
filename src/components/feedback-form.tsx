import { ExternalLink, MessageSquare } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

export function FeedbackForm({ align = "end" }: { align?: "start" | "center" | "end" }) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label="Feedback" title="Feedback">
          <MessageSquare />
        </Button>
      </PopoverTrigger>
      <PopoverContent align={align} className="w-80 space-y-3">
        <p className="text-sm font-medium">Feedback on GitHub</p>
        <p className="text-sm text-muted">
          GitHub issues are public. Leave out private details and screenshots.
        </p>
        <Button asChild>
          <a
            href="https://github.com/craigcossairt/Longshot/issues/new"
            target="_blank"
            rel="noopener noreferrer"
          >
            Open GitHub issue
            <ExternalLink aria-hidden="true" />
          </a>
        </Button>
      </PopoverContent>
    </Popover>
  );
}
