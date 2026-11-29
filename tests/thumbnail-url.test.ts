import { describe, expect, it } from "vitest";
import { thumbnailUrl } from "../src/lib/tracks";

describe("thumbnailUrl", () => {
  it("asks for a copy sized to the row at 3x scaling", () => {
    expect(thumbnailUrl("https://lh3.googleusercontent.com/abc=w544-h544-l90-rj", 40)).toBe(
      "https://lh3.googleusercontent.com/abc=w120-h120-l90-rj",
    );
    expect(thumbnailUrl("https://lh3.googleusercontent.com/abc=w544-h544", 56)).toBe(
      "https://lh3.googleusercontent.com/abc=w168-h168",
    );
  });

  it("never asks for a larger copy than the URL already names", () => {
    const small = "https://lh3.googleusercontent.com/abc=w60-h60-l90-rj";
    expect(thumbnailUrl(small, 40)).toBe(small);
  });

  it("leaves URLs without a size suffix and empty URLs alone", () => {
    expect(thumbnailUrl("https://i.ytimg.com/vi/xyz/sddefault.jpg", 40)).toBe(
      "https://i.ytimg.com/vi/xyz/sddefault.jpg",
    );
    expect(thumbnailUrl("/artwork-placeholder.svg", 40)).toBe("/artwork-placeholder.svg");
    expect(thumbnailUrl("", 40)).toBe("");
  });
});
