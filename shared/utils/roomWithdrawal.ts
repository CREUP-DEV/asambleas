import type { AssemblyStatus } from "../constants/domain";

/**
 * Whether the Mesa may record in the room that a document's presenter
 * withdraws it (POST .../documents/[document]/withdraw,
 * withdrawDocumentInRoom): the assembly in session, the document published
 * (what the room debates) and without its final vote. The server's rule,
 * and the console's, which offers «Registrar la retirada» only then.
 */
export type RoomWithdrawalRefusal =
  | "not_in_session"
  | "not_published"
  | "voted";

export function roomWithdrawalRefusal(
  document: {
    status: string;
    publishedAt: Date | string | null;
    /** The final vote in force (documents.finalVoteId), or whether it has one. */
    finalVoted: boolean;
  },
  assemblyStatus: AssemblyStatus | null,
): RoomWithdrawalRefusal | null {
  if (assemblyStatus !== "in_session") return "not_in_session";
  if (document.status !== "published" || document.publishedAt === null) {
    return "not_published";
  }
  if (document.finalVoted) return "voted";
  return null;
}
