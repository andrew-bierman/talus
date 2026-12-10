import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Popover, PopoverAnchor, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

const webRoot = join(import.meta.dir, "..", "..", "..");

describe("shadcn workspace config, cn() merger, and Radix primitives", () => {
  test("validates components.json and tsconfig.json @/* path aliases for Tailwind CSS v4", () => {
    const config = JSON.parse(readFileSync(join(webRoot, "components.json"), "utf8")) as {
      rsc: boolean;
      tsx: boolean;
      iconLibrary: string;
      tailwind: { config: string; css: string; cssVariables: boolean };
      aliases: Record<string, string>;
    };
    expect(config.rsc).toBe(false);
    expect(config.tsx).toBe(true);
    expect(config.iconLibrary).toBe("lucide");
    expect(config.tailwind.config).toBe("");
    expect(config.tailwind.css).toBe("src/styles.css");
    expect(config.tailwind.cssVariables).toBe(true);
    expect(config.aliases).toEqual({
      components: "@/components",
      utils: "@/lib/utils",
      ui: "@/components/ui",
      lib: "@/lib",
      hooks: "@/hooks",
    });

    const tsconfig = JSON.parse(readFileSync(join(webRoot, "tsconfig.json"), "utf8")) as {
      compilerOptions: { paths: Record<string, string[]> };
    };
    expect(tsconfig.compilerOptions.paths["@/*"]).toEqual(["./src/*"]);
  });

  test("resolves Tailwind v4 class conflicts via cn() while preserving non-conflicting modifiers", () => {
    expect(cn("px-2 py-1", false && "hidden", "px-4")).toBe("py-1 px-4");
    expect(cn("p-4", "px-2")).toBe("p-4 px-2");
    expect(cn("px-2 pl-1", "p-4")).toBe("p-4");
    expect(cn("text-[13px] text-fg-2", "text-accent")).toBe("text-[13px] text-accent");
    expect(cn("text-[13px] text-fg", "text-[17px]")).toBe("text-fg text-[17px]");
    expect(cn("rounded-lg bg-panel-2", "rounded-[22px] bg-panel-solid")).toBe("rounded-[22px] bg-panel-solid");
    expect(cn("sm:px-3", "sm:px-6", "max-sm:px-2")).toBe("sm:px-6 max-sm:px-2");
    expect(cn({ "font-medium": true, "font-bold": true })).toBe("font-bold");
  });

  test("renders shadcn Button (including Radix Slot asChild), Dialog, and Popover triggers cleanly", () => {
    const btnHtml = renderToStaticMarkup(
      <Button variant="secondary" size="sm" className="px-5">
        Open sheet
      </Button>,
    );
    expect(btnHtml).toContain('data-slot="button"');
    expect(btnHtml).toContain('data-variant="secondary"');
    expect(btnHtml).toContain('data-size="sm"');
    expect(btnHtml).toContain('type="button"');
    expect(btnHtml).toContain("btn btn-sm px-5");

    const linkHtml = renderToStaticMarkup(
      <Button asChild variant="ghost" size="sm">
        <a href="/docs">OpenAPI</a>
      </Button>,
    );
    expect(linkHtml.startsWith("<a ")).toBe(true);
    expect(linkHtml).toContain('href="/docs"');
    expect(linkHtml).toContain('data-slot="button"');
    expect(buttonVariants({ variant: "destructive", size: "sm" })).toContain("bg-danger");

    const dialogTriggerHtml = renderToStaticMarkup(
      <Dialog open={false}>
        <DialogTrigger asChild>
          <Button variant="primary">Pair QR</Button>
        </DialogTrigger>
        <DialogHeader>
          <DialogTitle>talus.local</DialogTitle>
          <DialogDescription>Rig Wi-Fi</DialogDescription>
        </DialogHeader>
      </Dialog>,
    );
    expect(dialogTriggerHtml).toContain('aria-haspopup="dialog"');
    expect(dialogTriggerHtml).toContain('data-state="closed"');

    const popoverTriggerHtml = renderToStaticMarkup(
      <Popover open={false}>
        <PopoverAnchor>
          <PopoverTrigger asChild>
            <button id="rail-shortcuts-btn" type="button">?</button>
          </PopoverTrigger>
        </PopoverAnchor>
      </Popover>,
    );
    expect(popoverTriggerHtml).toContain('id="rail-shortcuts-btn"');
    expect(popoverTriggerHtml).toContain('aria-haspopup="dialog"');
    expect(popoverTriggerHtml).toContain('aria-expanded="false"');
  });
});
