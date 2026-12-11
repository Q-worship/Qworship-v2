import { useEffect, useState } from "react";
import { ExternalLink, Send } from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { useLtService } from "@/hooks/useLtService";
import { useAuthStore } from "@/features/auth/auth.store";
import { useLowerThirdStore } from "@/stores/useLowerThirdStore";
import { useMainPresentationStore } from "@/stores/useMainPresentationStore";
import { LtServiceNotice } from "@/components/ltService/LtServiceNotice";
import type { PushResult } from "@/lib/ltPush";
import {
  OUTPUT_HEIGHT,
  OUTPUT_LABEL,
  OUTPUT_WIDTH,
  fitScale,
  outputUrl,
  type OutputKind,
} from "@/lib/outputPreview";

// Transparency shows as a checkerboard, the way a video editor draws it: the
// lower-third and idle Main pages are see-through by design (OBS composites
// them), and on a plain background they would look like a blank, broken page.
const CHECKERBOARD: React.CSSProperties = {
  backgroundColor: "#2a2438",
  backgroundImage:
    "linear-gradient(45deg, #342d47 25%, transparent 25%), linear-gradient(-45deg, #342d47 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #342d47 75%), linear-gradient(-45deg, transparent 75%, #342d47 75%)",
  backgroundSize: "24px 24px",
  backgroundPosition: "0 0, 0 12px, 12px -12px, -12px 0px",
};

/**
 * The real OBS/NDI output page for one output, shown inside the app.
 *
 * It is the same room OBS is watching, so what appears here is what goes to
 * stream, and "Send sample" puts a sample on that live output exactly as the
 * template cards and the Preview icon already do.
 */
export function OutputPreviewDialog({
  open,
  onClose,
  kind,
}: {
  open: boolean;
  onClose: () => void;
  kind: OutputKind;
}) {
  const { toast } = useToast();
  const { baseUrl, health } = useLtService();
  const userId = useAuthStore((s) => s.user?.id);
  const previewTemplate = useLowerThirdStore((s) => s.previewTemplate);
  const getSelectedTemplate = useLowerThirdStore((s) => s.getSelectedTemplate);
  const previewSample = useMainPresentationStore((s) => s.previewSample);

  // A callback ref, not useRef: the dialog's content mounts a render after
  // `open` flips, so a plain ref is still empty when an effect first runs.
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  const [scale, setScale] = useState(fitScale(0));
  const [sending, setSending] = useState(false);

  useEffect(() => {
    if (!box) return;
    const measure = () => setScale(fitScale(box.clientWidth));
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, [box]);

  const url = outputUrl(kind, baseUrl, userId);

  const sendSample = async () => {
    setSending(true);
    let result: PushResult;
    try {
      if (kind === "lowerThird") {
        const template = getSelectedTemplate();
        result = template
          ? await previewTemplate(template, userId)
          : {
              ok: false,
              reason: "error",
              title: "Pick a template first",
              description: "Choose a lower third on the settings page, then send the sample.",
            };
      } else {
        result = await previewSample(userId ?? null);
      }
    } finally {
      setSending(false);
    }

    if (result.ok) {
      toast({
        title: "Sent to stream",
        description: `A sample is now on your ${OUTPUT_LABEL[kind].toLowerCase()} output.`,
      });
    } else {
      toast({ title: result.title, description: result.description, variant: "destructive" });
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next: boolean) => !next && onClose()}>
      <DialogContent
        className="max-w-4xl w-[92vw] bg-[#130f1d] border-gray-700/50 p-6 flex flex-col gap-4"
        data-testid="modal-output-preview"
      >
        <DialogTitle className="text-white text-lg font-bold">
          {OUTPUT_LABEL[kind]} screen
        </DialogTitle>

        <LtServiceNotice health={health} />

        <div
          ref={setBox}
          className="relative w-full overflow-hidden rounded-lg border border-white/10"
          style={{ aspectRatio: `${OUTPUT_WIDTH} / ${OUTPUT_HEIGHT}`, ...CHECKERBOARD }}
        >
          {/* Only mounted while open: the page holds a live connection to the
              output service, and closing the window must let it go. */}
          {open && url ? (
            <iframe
              key={url}
              src={url}
              title={`${OUTPUT_LABEL[kind]} output`}
              referrerPolicy="no-referrer"
              sandbox="allow-scripts allow-same-origin"
              style={{
                position: "absolute",
                top: 0,
                left: 0,
                width: OUTPUT_WIDTH,
                height: OUTPUT_HEIGHT,
                border: 0,
                background: "transparent",
                transform: `scale(${scale})`,
                transformOrigin: "top left",
              }}
            />
          ) : (
            <div className="absolute inset-0 flex items-center justify-center text-sm text-gray-400">
              {url ? null : "Sign in to see your output screen."}
            </div>
          )}
        </div>

        <p className="text-xs text-gray-400">
          This is the page OBS and NDI receive, so it stays clear until something is on screen.
          Press <strong className="text-gray-200">Send sample</strong> to see it with sample
          text.
        </p>

        <div className="flex items-center justify-end gap-2">
          {url && (
            <a
              href={url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-lg border border-gray-700/60 bg-gray-800 px-3 py-2 text-sm text-gray-300 hover:bg-gray-700 hover:text-white"
            >
              <ExternalLink className="h-4 w-4" />
              Open in new tab
            </a>
          )}
          <Button
            onClick={sendSample}
            disabled={sending || !url}
            className="bg-purple-600 text-white hover:bg-purple-500"
            data-testid="button-send-sample"
          >
            <Send className="mr-1.5 h-4 w-4" />
            {sending ? "Sending…" : "Send sample"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
