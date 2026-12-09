import assert from "node:assert/strict";
import { test } from "node:test";

import { Event } from "./page-document.mjs";
import { openPage } from "./script-harness.mjs";

function controls() {
  let time = 0;
  let nextFrame = 0;
  let changed;
  const frames = new Map();
  const preference = { matches: false, addEventListener(_type, listener) { changed = listener; } };
  const page = openPage("<html><body><button class='btn'>First</button><button class='btn'>Second</button></body></html>", undefined, {
    script: "motion-surfaces.js",
    prepare(document, window) {
      window.requestAnimationFrame = (frame) => { frames.set(++nextFrame, frame); return nextFrame; };
      window.cancelAnimationFrame = (id) => frames.delete(id);
      window.matchMedia = (rule) => rule.includes("reduced-motion") ? preference : { matches: false };
      document.querySelectorAll("button").forEach((button) => {
        const properties = new Map();
        button.style = {
          setProperty: (key, value) => properties.set(key, value),
          getPropertyValue: (key) => properties.get(key),
          removeProperty: (key) => properties.delete(key),
        };
      });
    },
  });
  return {
    document: page.document,
    buttons: page.document.querySelectorAll("button"),
    settle() {
      for (let i = 0; i < 120 && frames.size; i++) {
        time += 16;
        const pending = Array.from(frames.values());
        frames.clear();
        pending.forEach((callback) => callback(time));
      }
      assert.equal(frames.size, 0, "the spring stopped requesting animation frames");
    },
    reduce(matches) {
      preference.matches = matches;
      changed();
    },
  };
}

function pointer(el, type, pointerId, relatedTarget = null) {
  el.dispatchEvent(Object.assign(new Event(type, { bubbles: true }), {
    pointerId, pointerType: "touch", button: 0, relatedTarget,
  }));
}

function scale(button) {
  return button.style.getPropertyValue("--press-scale");
}

test("release, cancellation and leaving a control settle the correct pointer spring", () => {
  const motion = controls();
  const [first, second] = motion.buttons;
  pointer(first, "pointerdown", 1);
  pointer(second, "pointerdown", 2);
  motion.settle();
  assert.equal(scale(first), "0.9840");
  assert.equal(scale(second), "0.9840");

  pointer(first, "pointerup", 1);
  motion.settle();
  assert.equal(scale(first), undefined);
  assert.equal(scale(second), "0.9840");

  pointer(second, "pointerdown", 3);
  pointer(second, "pointercancel", 2);
  motion.settle();
  assert.equal(scale(second), "0.9840");

  pointer(second, "pointerout", 3, first);
  motion.settle();
  assert.equal(scale(second), undefined);
});

test("hiding a tab or enabling reduced motion resets interrupted springs", () => {
  const motion = controls();
  const [button] = motion.buttons;
  pointer(button, "pointerdown", 1);
  motion.settle();
  pointer(button, "pointerup", 1);
  motion.document.hidden = true;
  motion.document.dispatchEvent(new Event("visibilitychange"));
  assert.equal(scale(button), undefined);
  motion.settle();

  motion.document.hidden = false;
  pointer(button, "pointerdown", 2);
  motion.settle();
  assert.equal(scale(button), "0.9840");
  motion.reduce(true);
  pointer(button, "pointerdown", 3);
  assert.equal(scale(button), undefined);
  motion.reduce(false);
  motion.settle();
  assert.equal(scale(button), undefined);
});
