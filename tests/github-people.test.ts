import { describe, expect, it } from "vitest";
import { matchGithubPerson, parseGithubUsers } from "@/server/github-people";

const people = [
  { id: "u1", name: "Noa Levinson", email: "noa@example.com" },
  { id: "u2", name: "Noa Mizrahi", email: "noam@example.com" },
  { id: "u3", name: "Dana Cohen", email: "dana@example.com" },
  { id: "u4", name: "Dana Cohen", email: "dana.c@example.com" },
];
const none = new Map<string, string>();

describe("linking GitHub usernames to people", () => {
  it("matches a unique full name from the GitHub profile", () => {
    expect(matchGithubPerson({ login: "n1noa", name: "Noa Levinson" }, people, none)).toBe("u1");
    expect(matchGithubPerson({ login: "x", name: "  noa   LEVINSON " }, people, none)).toBe("u1");
  });

  it("never matches on a first name alone or an ambiguous name", () => {
    expect(matchGithubPerson({ login: "noa", name: "Noa" }, people, none)).toBeNull();
    expect(matchGithubPerson({ login: "dc", name: "Dana Cohen" }, people, none)).toBeNull();
    expect(matchGithubPerson({ login: "ghost" }, people, none)).toBeNull();
  });

  it("prefers a public email, and GITHUB_USERS overrides everything", () => {
    expect(matchGithubPerson({ login: "dc", name: "Dana Cohen", email: "Dana@example.com" }, people, none)).toBe("u3");
    const overrides = parseGithubUsers("n1noa = noam@example.com, broken, dc=dana.c@example.com");
    expect(matchGithubPerson({ login: "N1Noa", name: "Noa Levinson" }, people, overrides)).toBe("u2");
    expect(matchGithubPerson({ login: "dc", name: "Dana Cohen" }, people, overrides)).toBe("u4");
  });
});
