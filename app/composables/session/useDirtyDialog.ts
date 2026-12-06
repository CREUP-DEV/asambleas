import SessionConfirmDialog from "~/components/session/ConfirmDialog.vue";
import type { SessionConfirmProps } from "./useSessionConsole";
import { commitFocusedField } from "./dirtyDialog";

/** What the question before losing the work says. */
export interface DirtyDialogQuestion {
  title: string;
  description: string;
}

/**
 * A console dialog that holds unsaved work (E-127/M-117): counted votes or
 * ballots, a roll call under way, a passage's wording. While `dirty` holds,
 * Escape and a click outside do nothing, and the X and «Cancelar», which
 * close through the modal's `update:open`, ask first with the console's
 * own confirmation (SessionConfirmDialog). Bind it as
 * `:open="open" :dismissible="false" @update:open="onOpenUpdate"
 * @close:prevent="onDismiss"`, never `v-model:open`: a close after saving
 * sets `open` itself and never asks.
 *
 * The modal is never dismissible by itself: Escape and a click outside
 * reach `onDismiss`, which first commits the field being typed in
 * (commitFocusedField: a number field passes a count to its model only on
 * blur) and only then reads `dirty`, so a first count typed and not yet
 * left is not lost. A clean dialog then closes; a dirty one stays, or asks
 * with `askOnDismiss` (DocumentRecordDialog, a slideover edited like a
 * page, where ignoring Escape would seem broken).
 *
 * `confirm` is the console's (`session.confirm`); a dialog used outside
 * the console (the wording dialog on the consolidated text) opens the same
 * confirmation through the overlay.
 */
export function useDirtyDialog(options: {
  /** The dialog's open state, set only once the work may go. */
  open: { value: boolean };
  dirty: () => boolean;
  question: () => DirtyDialogQuestion;
  confirm?: (props: SessionConfirmProps) => Promise<boolean>;
  /** Escape and a click outside ask too, instead of doing nothing. */
  askOnDismiss?: boolean;
}) {
  const { t } = useI18n();
  const overlay = options.confirm ? null : useOverlay();
  let asking = false;

  async function ask(question: DirtyDialogQuestion): Promise<boolean> {
    const props: SessionConfirmProps = {
      ...question,
      confirmLabel: t("common.discard"),
      confirmIcon: "i-lucide-trash-2",
      confirmColor: "warning",
    };
    if (options.confirm) return options.confirm(props);
    const modal = overlay!.create(SessionConfirmDialog, {
      destroyOnClose: true,
    });
    return (await modal.open(props)) === true;
  }

  /**
   * Whether the work may go: true at once when there is none, otherwise
   * the Mesa's answer to `question` (the close question by default). One
   * question at a time: another request meanwhile answers no.
   */
  async function discardAllowed(
    question: DirtyDialogQuestion = options.question(),
  ): Promise<boolean> {
    if (!options.dirty()) return true;
    if (asking) return false;
    asking = true;
    try {
      return await ask(question);
    } finally {
      asking = false;
    }
  }

  async function onOpenUpdate(value: boolean): Promise<void> {
    if (value || (await discardAllowed())) options.open.value = value;
  }

  /**
   * Escape or a click outside (the modal's `close:prevent`): commits the
   * field being typed in, then closes a clean dialog. A dirty one keeps
   * the focus where the Mesa was typing and stays open, or asks with
   * `askOnDismiss`.
   */
  async function onDismiss(): Promise<void> {
    const field = commitFocusedField(
      import.meta.client
        ? (document.activeElement as HTMLElement | null)
        : null,
    );
    await nextTick();
    if (!options.open.value) return;
    if (!options.dirty()) {
      options.open.value = false;
      return;
    }
    if (field?.isConnected) field.focus({ preventScroll: true });
    if (options.askOnDismiss) await onOpenUpdate(false);
  }

  return { onDismiss, onOpenUpdate, discardAllowed };
}
