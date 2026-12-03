import { useEffect, useMemo, useRef, useState } from "react";
import {
  buildCardSpec,
  CARD_HEIGHT,
  CARD_WIDTH,
  copyBetCardImage,
  downloadBetCardPng,
  drawBetCard,
  getCachedHaloLogoImage,
  loadHaloLogoImage,
  tryCopyBetCardToClipboard,
  type CardRenderInput,
} from "../../cards/renderCard";

export function ShareCardPanel({
  input,
  compact = false,
}: {
  input: CardRenderInput;
  compact?: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const spec = useMemo(() => buildCardSpec(input), [input]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let alive = true;
    const render = (logoImg: HTMLImageElement | null) => {
      if (!alive) return;
      try {
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        drawBetCard(ctx, spec, logoImg);
      } catch {
        // Non-canvas environment (e.g. jsdom unit test)
      }
    };
    const cached = getCachedHaloLogoImage();
    render(cached);
    if (!cached) {
      void loadHaloLogoImage().then((img) => {
        if (img) render(img);
      });
    }
    return () => {
      alive = false;
    };
  }, [spec]);

  async function onDownload() {
    setBusy(true);
    setStatus(null);
    try {
      await downloadBetCardPng(input);
      setStatus("Saved PNG card!");
      setTimeout(() => setStatus(null), 2500);
    } catch {
      setStatus("Could not save image in this browser.");
    } finally {
      setBusy(false);
    }
  }

  async function onCopyImage() {
    setBusy(true);
    setStatus(null);
    try {
      const res = await copyBetCardImage(input);
      setStatus(res.mode === "copied" ? "Card image copied — paste into iMessage, Telegram, or X!" : "Saved PNG card (clipboard image fallback).");
      setTimeout(() => setStatus(null), 3000);
    } catch {
      setStatus("Could not copy image in this browser.");
    } finally {
      setBusy(false);
    }
  }

  async function onShareOnX() {
    const copied = await tryCopyBetCardToClipboard(input);
    setStatus(
      copied
        ? "Card copied! Press Cmd+V in X to attach it, or hit Post for the live preview card."
        : "Opening X — hit Post to show the live preview card.",
    );
    setTimeout(() => setStatus(null), 5000);
  }

  const tweetHref = `https://x.com/intent/post?text=${encodeURIComponent(spec.tweetText)}`;

  return (
    <div className={compact ? "share-card-compact" : "card share-card-panel"}>
      {!compact && (
        <div className="row between wrap" style={{ marginBottom: 10 }}>
          <div>
            <h3 className="card-h" style={{ margin: 0 }}>
              {spec.kind === "result" ? "Shareable Result Receipt" : "Shareable Challenge Card"}
            </h3>
            <p className="muted small" style={{ margin: "2px 0 0" }}>
              Drop straight into group chats or X — generated right in your browser.
            </p>
          </div>
          <span className="pill pill-plain">1200×675 PNG</span>
        </div>
      )}

      <div className="share-canvas-wrap">
        <canvas
          ref={canvasRef}
          width={CARD_WIDTH}
          height={CARD_HEIGHT}
          className="share-canvas"
          aria-label={`${spec.kind === "result" ? "Result" : "Challenge"} card: ${spec.headline}`}
        />
      </div>

      <div className="row wrap" style={{ marginTop: 12 }}>
        <button type="button" className="btn small primary" disabled={busy} onClick={() => void onDownload()}>
          Download Card (PNG)
        </button>
        <button type="button" className="btn small" disabled={busy} onClick={() => void onCopyImage()}>
          Copy Image
        </button>
        <a
          className="btn small"
          href={tweetHref}
          target="_blank"
          rel="noreferrer"
          onClick={() => void onShareOnX()}
        >
          Share on X
        </a>
      </div>

      {status && (
        <p className="success-box" style={{ marginTop: 10, marginBottom: 0 }}>
          {status}
        </p>
      )}
    </div>
  );
}
