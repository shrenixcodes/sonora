import { describe, it, expect, vi } from "vitest";
import { attachSlider } from "../src/lib/slider";

function setup(step = 0.1) {
  const bar = document.createElement("div");
  document.body.appendChild(bar);
  bar.getBoundingClientRect = () => ({ left: 100, width: 200, right: 300, top: 0, bottom: 10, height: 10, x: 100, y: 0, toJSON() {} });
  // jsdom has no pointer capture.
  bar.setPointerCapture = vi.fn();
  bar.releasePointerCapture = vi.fn();
  bar.hasPointerCapture = vi.fn(() => true);
  const onInput = vi.fn();
  const onCommit = vi.fn();
  const slider = attachSlider(bar, { label: "Volume", onInput, onCommit, step: () => step });
  return { bar, slider, onInput, onCommit };
}

const pointer = (type: string, clientX: number) =>
  Object.assign(new MouseEvent(type, { clientX, button: 0, bubbles: true, cancelable: true }), { pointerId: 1 });

describe("attachSlider", () => {
  it("follows a drag and commits once, where it was released", () => {
    const { bar, slider, onInput, onCommit } = setup();
    bar.dispatchEvent(pointer("pointerdown", 150));
    expect(slider.dragging).toBe(true);
    bar.dispatchEvent(pointer("pointermove", 250));
    // Past the end of the bar the value stays at the maximum.
    bar.dispatchEvent(pointer("pointermove", 900));
    bar.dispatchEvent(pointer("pointerup", 900));

    expect(onInput.mock.calls.map(([v]) => v)).toEqual([0.25, 0.75, 1]);
    expect(onCommit.mock.calls).toEqual([[1]]);
    expect(slider.dragging).toBe(false);
    expect(bar.style.getPropertyValue("--value")).toBe("1");
  });

  it("keeps the handle on the bar when dragged past either end", () => {
    const { bar, onCommit } = setup();
    bar.dispatchEvent(pointer("pointerdown", 150));
    bar.dispatchEvent(pointer("pointermove", -400));
    expect(bar.style.getPropertyValue("--value")).toBe("0");
    bar.dispatchEvent(pointer("pointermove", 900));
    bar.dispatchEvent(pointer("pointerup", 900));
    expect(bar.style.getPropertyValue("--value")).toBe("1");
    // Nothing can push the handle or fill past the track.
    expect(bar.getAttribute("style")).not.toContain("pull");
    expect(bar.classList.contains("is-rebounding")).toBe(false);
    expect(onCommit).toHaveBeenCalledWith(1);
  });

  it("rings the bar for keyboard focus only", () => {
    const { bar } = setup();
    bar.dispatchEvent(pointer("pointerdown", 150));
    bar.dispatchEvent(pointer("pointerup", 150));
    expect(bar.classList.contains("is-pointer-focus")).toBe(true);
    bar.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", cancelable: true }));
    expect(bar.classList.contains("is-pointer-focus")).toBe(false);
    bar.dispatchEvent(pointer("pointerdown", 150));
    bar.dispatchEvent(new FocusEvent("blur"));
    expect(bar.classList.contains("is-pointer-focus")).toBe(false);
  });

  it("ignores outside updates while dragging", () => {
    const { bar, slider } = setup();
    bar.dispatchEvent(pointer("pointerdown", 150));
    slider.setValue(0.9);
    expect(bar.getAttribute("aria-valuenow")).toBe("25");
  });

  it("moves by one step per wheel notch and arrow key", () => {
    const { bar, slider, onCommit } = setup(0.1);
    slider.setValue(0.5);
    bar.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, cancelable: true }));
    bar.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", cancelable: true }));
    bar.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", cancelable: true }));
    bar.dispatchEvent(new KeyboardEvent("keydown", { key: "End", cancelable: true }));

    expect(onCommit.mock.calls.map(([v]) => Number(v.toFixed(2)))).toEqual([0.6, 0.5, 0.4, 1]);
  });
  it("ends a drag when it loses the pointer without a pointerup, so it does not freeze", () => {
    const { bar, slider, onCommit } = setup();
    bar.dispatchEvent(pointer("pointerdown", 150));
    // The window lost focus mid-drag: no pointerup ever arrives.
    bar.dispatchEvent(pointer("lostpointercapture", 150));
    expect(slider.dragging).toBe(false);
    expect(onCommit).toHaveBeenCalledTimes(1);
    slider.setValue(0.9);
    expect(bar.style.getPropertyValue("--value")).toBe("0.9");
  });

  it("does nothing for a wheel notch or key when the step is zero", () => {
    const { bar, onInput, onCommit } = setup(0);
    bar.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, cancelable: true }));
    bar.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", cancelable: true }));
    expect(onInput).not.toHaveBeenCalled();
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("ignores pointer, wheel and keys while disabled, and says so", () => {
    const { bar, slider, onInput, onCommit } = setup();
    slider.setEnabled(false);
    expect(bar.getAttribute("aria-disabled")).toBe("true");
    bar.dispatchEvent(pointer("pointerdown", 150));
    bar.dispatchEvent(pointer("pointerup", 150));
    bar.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, cancelable: true }));
    bar.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", cancelable: true }));
    expect(slider.dragging).toBe(false);
    expect(onInput).not.toHaveBeenCalled();
    expect(onCommit).not.toHaveBeenCalled();
    // Outside updates still show.
    slider.setValue(0.4);
    expect(bar.style.getPropertyValue("--value")).toBe("0.4");

    slider.setEnabled(true);
    expect(bar.hasAttribute("aria-disabled")).toBe(false);
    bar.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", cancelable: true }));
    expect(onCommit).toHaveBeenCalledTimes(1);
  });
});
