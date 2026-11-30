import Link from "next/link";
import { Wordmark } from "@/components/ui";

export default function NotFound() {
  return (
    <div className="grid min-h-dvh place-items-center px-6">
      <div className="max-w-sm">
        <Link href="/" aria-label="Parley home">
          <Wordmark />
        </Link>
        <h1 className="mt-8 text-[28px] font-semibold leading-tight tracking-[-0.03em]">There is no room here.</h1>
        <p className="mt-3 text-[15px] leading-relaxed text-ink-2">
          The link may be mistyped, or the room no longer exists. Room links look like{" "}
          <span className="font-mono text-[13px]">/r/k3fq-x2ma-p9tn</span>.
        </p>
        <Link
          href="/"
          className="mt-6 inline-flex h-9 items-center rounded-lg bg-ink px-3.5 text-[13.5px] font-medium text-bg transition-colors hover:bg-ink/85"
        >
          Open a new room
        </Link>
      </div>
    </div>
  );
}
