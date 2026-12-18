/**
 * The projector's screen: full screen in and out, and kept on.
 *
 * SES-12: nobody touches the projector's computer during a long debate,
 * and the system would turn the screen off after a few minutes. While the
 * page is open and visible it holds a screen wake lock. The browser drops
 * it whenever the tab is hidden and VueUse asks again once it is visible;
 * leaving the page releases it. Where the browser has no Wake Lock API, or
 * refuses (battery saver, a permissions policy), nothing happens and
 * nothing is shown.
 */
export function useProjectionDisplay() {
  const {
    isFullscreen,
    isSupported: fullscreenSupported,
    toggle: toggleFullscreen,
  } = useFullscreen();
  /**
   * Full screen in or out, and the button lets the focus go: the projector
   * would otherwise show its focus ring over the room until someone clicks
   * elsewhere.
   */
  function onFullscreenClick(event: MouseEvent): void {
    void toggleFullscreen();
    (event.currentTarget as HTMLElement | null)?.blur();
  }

  const wakeLock = useWakeLock();
  onMounted(() => {
    if (wakeLock.isSupported.value)
      void wakeLock.request("screen").catch(() => {});
  });

  return { isFullscreen, fullscreenSupported, onFullscreenClick };
}
