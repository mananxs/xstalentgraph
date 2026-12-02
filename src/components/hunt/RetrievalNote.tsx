"use client";

import { describeRetrieval, type RetrievalReq } from "@/lib/retrievalStatus";
import { Notice } from "./ui";

/** The result of the last "Get profile & resume" request for one candidate, with the reason when it did not fully work. */
export function RetrievalNote({ req }: { req: RetrievalReq | null | undefined }) {
  if (!req) return null;
  const v = describeRetrieval(req);
  return (
    <Notice tone={v.tone}>
      <b>{v.label}.</b> {v.detail}
    </Notice>
  );
}
