import type { ComputedRef } from "vue";

/**
 * Whether the reader may still change the current assembly: false once it
 * is closed, unless the reader is an Admin (owner's decision of
 * 2026-12-16; `AssemblyCapabilities.write`, from the server's
 * assemblyWritable). Controls that only a permission gates and that write
 * what a closed assembly locks (its settings and calendar, the
 * convocatoria, the agenda, documents, amendments, the room, the control
 * sheet's result and «tratado») also read this. What a closed assembly
 * still takes (notes, read marks, downloads, the acta de acuerdos,
 * signing, corrections of form, the control sheet's observations, Drive,
 * reopening) never does. False until the assembly loads.
 */
export function useAssemblyWritable(): ComputedRef<boolean> {
  const { assembly } = useCurrentAssembly();
  return computed(() => assembly.value?.can.write === true);
}
