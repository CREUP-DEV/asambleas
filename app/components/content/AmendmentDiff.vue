<script setup lang="ts">
import type { AmendmentOp, Block } from "~~/shared/types/content";
import { previewAmendment } from "~~/shared/utils/content/consolidate";
import { validateOps } from "~~/shared/utils/content/ops";
import { createLastResultCache } from "./-lastResult";

/**
 * The changes of one amendment over the base version, in diff mode: the
 * touched blocks (plus `context` blocks around them) with insertions and
 * removals marked as the user's diff preference says.
 *
 * Operations that no longer apply to `base` show a warning instead of a
 * broken preview.
 * Headings in the excerpt are styled text, not page headings.
 */
const props = withDefaults(
  defineProps<{
    base: Block[];
    ops: AmendmentOp[];
    /** Amendment id, used to attribute the changes. */
    id: string;
    /** Unchanged blocks shown before and after each change. */
    context?: number;
    /** Highlights the fragments of this amendment (when several are shown). */
    focus?: string | null;
    interactive?: boolean;
  }>(),
  { context: 0, focus: null, interactive: false },
);

const emit = defineEmits<{
  "block-click": [blockId: string, event: MouseEvent | KeyboardEvent];
  "amendment-click": [amendmentId: string];
}>();

const { t } = useI18n();

const hasOps = computed(() => props.ops.length > 0);
/**
 * The check and the preview, kept while the base, the operations (by
 * content), the amendment and the context stay the same: a reload of the
 * validation inbox brings equal operations as a new array, and gets the
 * same preview back, so nothing is drawn again (VAL-5).
 */
const opsKey = computed(() => JSON.stringify(props.ops));
const preview = createLastResultCache<{
  invalid: boolean;
  annotated: ReturnType<typeof previewAmendment>;
}>();
const result = computed(() =>
  preview([props.base, opsKey.value, props.id, props.context], () => {
    if (props.ops.length === 0) return { invalid: false, annotated: [] };
    if (validateOps(props.base, props.ops).length > 0) {
      return { invalid: true, annotated: [] };
    }
    return {
      invalid: false,
      annotated: previewAmendment(
        props.base,
        { id: props.id, ops: props.ops },
        Math.max(0, props.context),
      ),
    };
  }),
);
const invalid = computed(() => hasOps.value && result.value.invalid);
const annotated = computed(() => result.value.annotated);
</script>

<template>
  <div class="min-w-0">
    <UAlert
      v-if="invalid"
      color="warning"
      variant="subtle"
      icon="i-lucide-triangle-alert"
      :title="t('common.content.previewUnavailable')"
      :description="t('common.content.previewUnavailableDescription')"
    />

    <ContentView
      v-else-if="hasOps"
      :annotated="annotated"
      mode="diff"
      :focus="focus"
      :interactive="interactive"
      :headings="false"
      @block-click="(blockId, event) => emit('block-click', blockId, event)"
      @amendment-click="(amendmentId) => emit('amendment-click', amendmentId)"
    />
  </div>
</template>
