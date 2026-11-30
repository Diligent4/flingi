import { describe, expect, it } from "vitest";
import { avatarAfterSignIn, isSlackPhoto, nextAvatar, sourceOf, type AvatarSource } from "@/lib/avatars";

const slack = "https://avatars.slack-edge.com/2024-01-01/123_abc_192.jpg";
const google = "https://lh3.googleusercontent.com/a/ACg8ocK=s96-c";
const directory = "https://lh3.googleusercontent.com/a-/directory-photo=s100";
const none = { avatarUrl: null, avatarSource: null };

describe("people's pictures", () => {
  it("recognises Slack-hosted photos", () => {
    expect(isSlackPhoto(slack)).toBe(true);
    expect(isSlackPhoto("https://ca.slack-edge.com/T0-U0-abc-192")).toBe(true);
    expect(isSlackPhoto(google)).toBe(false);
    expect(isSlackPhoto("not a url")).toBe(false);
    expect(isSlackPhoto(null)).toBe(false);
  });

  it("tells where older pictures came from by host", () => {
    expect(sourceOf(slack, null)).toBe("SLACK");
    expect(sourceOf(google, null)).toBe("GOOGLE_SIGNIN");
    expect(sourceOf(directory, "GOOGLE_DIRECTORY")).toBe("GOOGLE_DIRECTORY");
    expect(sourceOf(null, "SLACK")).toBeNull();
  });

  it("keeps a Slack photo over a sign-in picture, and uses the sign-in picture to fill a gap", () => {
    expect(nextAvatar({ avatarUrl: slack, avatarSource: null }, "GOOGLE_SIGNIN", google)).toEqual({ avatarUrl: slack, avatarSource: "SLACK" });
    expect(nextAvatar(none, "GOOGLE_SIGNIN", google)).toEqual({ avatarUrl: google, avatarSource: "GOOGLE_SIGNIN" });
    expect(nextAvatar({ avatarUrl: "https://lh3.googleusercontent.com/old", avatarSource: null }, "GOOGLE_SIGNIN", google)).toEqual({ avatarUrl: google, avatarSource: "GOOGLE_SIGNIN" });
    expect(nextAvatar(none, "GOOGLE_SIGNIN", null)).toEqual(none);
  });

  it("puts a Workspace directory photo first, whichever source reports first", () => {
    const apply = (order: Array<[AvatarSource, string | null]>) => order.reduce((cur, [from, url]) => nextAvatar(cur, from, url), { avatarUrl: null as string | null, avatarSource: null as string | null });
    const reports: Array<[AvatarSource, string | null]> = [
      ["SLACK", slack],
      ["GOOGLE_DIRECTORY", directory],
      ["GOOGLE_SIGNIN", google],
    ];
    const want = { avatarUrl: directory, avatarSource: "GOOGLE_DIRECTORY" };
    expect(apply(reports)).toEqual(want);
    expect(apply([...reports].reverse())).toEqual(want);
    expect(apply([reports[1], reports[0], reports[2]])).toEqual(want);
  });

  it("never clears a picture because a sign-in came without one", () => {
    // An older Slack default served from Gravatar reads as a sign-in picture by host; a picture-less sign-in must keep it.
    const gravatar = "https://secure.gravatar.com/avatar/abc?s=192&d=https%3A%2F%2Fa.slack-edge.com%2Fdf10d%2Fimg%2Favatars%2Fava_0001-192.png";
    expect(avatarAfterSignIn({ avatarUrl: gravatar, avatarSource: null }, undefined)).toEqual({ avatarUrl: gravatar, avatarSource: "GOOGLE_SIGNIN" });
    expect(avatarAfterSignIn({ avatarUrl: google, avatarSource: "GOOGLE_SIGNIN" }, null)).toEqual({ avatarUrl: google, avatarSource: "GOOGLE_SIGNIN" });
    expect(avatarAfterSignIn({ avatarUrl: gravatar, avatarSource: null }, google)).toEqual({ avatarUrl: google, avatarSource: "GOOGLE_SIGNIN" });
    expect(avatarAfterSignIn(none, null)).toEqual(none);
  });

  it("lets a source take back only its own picture", () => {
    // Removed their Slack photo: the stale Slack link goes; a sign-in picture or directory photo stays.
    expect(nextAvatar({ avatarUrl: slack, avatarSource: "SLACK" }, "SLACK", null)).toEqual(none);
    expect(nextAvatar({ avatarUrl: google, avatarSource: "GOOGLE_SIGNIN" }, "SLACK", null)).toEqual({ avatarUrl: google, avatarSource: "GOOGLE_SIGNIN" });
    // Only Google's placeholder in the directory: a Slack photo stays, a directory photo goes.
    expect(nextAvatar({ avatarUrl: slack, avatarSource: "SLACK" }, "GOOGLE_DIRECTORY", null)).toEqual({ avatarUrl: slack, avatarSource: "SLACK" });
    expect(nextAvatar({ avatarUrl: directory, avatarSource: "GOOGLE_DIRECTORY" }, "GOOGLE_DIRECTORY", null)).toEqual(none);
  });
});
