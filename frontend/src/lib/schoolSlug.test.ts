import { describe, expect, it } from "vitest";

import { platformKeyFromPath, schoolSlugFromPath } from "./schoolSlug";

const KEY = "a8Kp92LmQx7Nw4BcT5Yz1Rj6Hd3Fs9Vb";

describe("Platform Admin addresses", () => {
  it("recognises a 32-character access key as the first segment", () => {
    expect(platformKeyFromPath(`/${KEY}/platform-admin/login`)).toBe(KEY);
    expect(platformKeyFromPath(`/${KEY}/platform/schools/1`)).toBe(KEY);
  });

  it("never treats a key as a school, nor anything else as a key", () => {
    expect(schoolSlugFromPath(`/${KEY}/platform/overview`)).toBeNull();
    expect(platformKeyFromPath("/greenwood/dashboard")).toBeNull();
    expect(platformKeyFromPath("/platform-admin/login")).toBeNull();
    expect(platformKeyFromPath(`/${KEY}x/platform`)).toBeNull(); // 33 characters
    expect(platformKeyFromPath(`/${KEY.slice(0, 31)}-/platform`)).toBeNull(); // not alphanumeric
    expect(schoolSlugFromPath("/greenwood/dashboard")).toBe("greenwood");
  });
});
