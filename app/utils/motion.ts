/**
 * Reduced motion, one rule (ARQ-36). CSS needs nothing: the global rule in
 * main.css (`prefers-reduced-motion: reduce`) cuts every transition and
 * animation, and `motion-safe:`/`motion-reduce:` are only for changing the
 * design (dropping a slide, stopping a loop). Scrolling from script is the
 * exception: a `behavior: "smooth"` passed in JS wins over the CSS
 * `scroll-behavior: auto`, so every scroll by script takes its behaviour from
 * here instead of writing "smooth".
 */

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

/** The reader asked the system for less motion (false outside a browser). */
export function prefersReducedMotion(): boolean {
  return globalThis.matchMedia?.(REDUCED_MOTION_QUERY).matches ?? false;
}

/** «smooth», or «auto» when the reader asked for less motion. */
export function motionScrollBehavior(): ScrollBehavior {
  return prefersReducedMotion() ? "auto" : "smooth";
}
