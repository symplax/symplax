import { Plus, Rocket, Settings } from "lucide-react";
import { Button } from "@/components/ui/button";
import Link from "next/link";

export default function QuickActions() {
  return (
    <div className="rounded-lg border border-border bg-card p-6">
      <h2 className="text-lg font-semibold text-foreground mb-6">
        Quick Actions
      </h2>

      <div className="space-y-3">
        {/* Primary Action */}
        <Button className="w-full h-11 bg-primary hover:bg-primary/90 text-white font-semibold border-0 justify-start gap-2">
          <Plus className="h-4 w-4" />
          Add Server
        </Button>

        {/* Secondary Actions */}
        <Button
          variant="outline"
          className="w-full h-11 justify-start gap-2 text-foreground hover:bg-accent"
          disabled
        >
          <Rocket className="h-4 w-4" />
          Deploy App
        </Button>

        <Button
          variant="ghost"
          className="w-full h-11 justify-start gap-2 text-muted-foreground hover:text-foreground hover:bg-accent"
          asChild
        >
          <Link href="/dashboard/settings">
            <Settings className="h-4 w-4" />
            Settings
          </Link>
        </Button>
      </div>

      {/* Help Section */}
      <div className="mt-6 pt-6 border-t border-border">
        <p className="text-sm text-muted-foreground mb-3">Need help?</p>
        <div className="space-y-2">
          <Link
            href="/docs"
            className="block text-sm text-primary hover:underline font-medium"
          >
            View documentation
          </Link>
          <Link
            href="/help"
            className="block text-sm text-primary hover:underline font-medium"
          >
            Contact support
          </Link>
        </div>
      </div>
    </div>
  );
}
