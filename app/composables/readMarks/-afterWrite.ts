/**
 * What the read marks do after a write's answer lands (REC-18): a read
 * that left before the write would land after it and put the old marks
 * back, so one on its way is replaced by a fresh read (`now`); while the
 * page hydrates a refresh hands back the copy the page loaded with, so it
 * waits for the app (`onReady`); with no read on its way, the answer is the
 * newest there is and nothing is read again (`none`).
 */
export function readMarksAfterWrite(input: {
  hydrating: boolean;
  status: string;
}): "now" | "onReady" | "none" {
  if (input.hydrating) return "onReady";
  return input.status === "pending" ? "now" : "none";
}
