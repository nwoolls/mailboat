import Reply from "@hugeicons/core-free-icons/ReplyIcon";
import ReplyAll from "@hugeicons/core-free-icons/ReplyAllIcon";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ForwardIcon, ReplyAllIcon, ReplyIcon } from "./icons";

afterEach(cleanup);

function paths(Icon: typeof ReplyIcon) {
  const { container } = render(<Icon />);
  return [...container.querySelectorAll("path")];
}

const shapes = (Icon: typeof ReplyIcon) => paths(Icon).map((p) => p.getAttribute("d"));
const shapesOf = (icon: typeof Reply) => icon.map(([, attrs]) => attrs.d);

describe("reply and forward icons", () => {
  it("draws Reply and Reply all with Gmail's bare arrows, not an envelope", () => {
    expect(shapes(ReplyIcon)).toEqual(shapesOf(Reply));
    expect(shapes(ReplyAllIcon)).toEqual(shapesOf(ReplyAll));
  });

  it("draws Forward as Reply turned to face right", () => {
    expect(shapes(ForwardIcon)).toEqual(shapesOf(Reply));
    expect(paths(ReplyIcon).every((p) => !p.hasAttribute("transform"))).toBe(true);
    expect(
      paths(ForwardIcon).every((p) => p.getAttribute("transform") === "matrix(-1 0 0 1 24 0)"),
    ).toBe(true);
  });
});
