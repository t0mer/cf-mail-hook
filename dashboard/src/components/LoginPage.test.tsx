import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { LoginPage } from "./LoginPage";

const jsonResponse = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

describe("LoginPage", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("asks for both fields and does not send a request when they are empty", async () => {
    const onSignedIn = vi.fn();
    render(<LoginPage onSignedIn={onSignedIn} />);

    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    expect(await screen.findByText("Enter your username.")).toBeTruthy();
    expect(screen.getByText("Enter your password.")).toBeTruthy();
    expect(screen.getByLabelText("Username").getAttribute("aria-invalid")).toBe("true");
    expect(fetch).not.toHaveBeenCalled();
    expect(onSignedIn).not.toHaveBeenCalled();
  });

  it("shows and hides the password", () => {
    render(<LoginPage onSignedIn={vi.fn()} />);
    const password = screen.getByLabelText("Password") as HTMLInputElement;
    expect(password.type).toBe("password");

    fireEvent.click(screen.getByRole("button", { name: "Show password" }));
    expect(password.type).toBe("text");
    expect(screen.getByRole("button", { name: "Hide password" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("signs in with JSON credentials and reports the user", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse(200, { user: "admin" }));
    const onSignedIn = vi.fn();
    render(<LoginPage onSignedIn={onSignedIn} />);

    fireEvent.change(screen.getByLabelText("Username"), { target: { value: " admin " } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "secret" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    await waitFor(() => expect(onSignedIn).toHaveBeenCalledWith("admin"));
    const [path, init] = vi.mocked(fetch).mock.calls[0]!;
    expect(path).toBe("/api/login");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({ username: "admin", password: "secret" });
  });

  it("shows a loading state while signing in and an error that clears the password", async () => {
    let finish!: (response: Response) => void;
    vi.mocked(fetch).mockReturnValueOnce(new Promise<Response>((resolve) => (finish = resolve)));
    render(<LoginPage onSignedIn={vi.fn()} />);

    fireEvent.change(screen.getByLabelText("Username"), { target: { value: "admin" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "wrong" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    expect(await screen.findByText("Signing in")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Signing in/ }).hasAttribute("disabled")).toBe(true);

    finish(jsonResponse(401, { error: "Invalid username or password" }));
    expect((await screen.findByRole("alert")).textContent).toContain("That username and password do not match");
    expect((screen.getByLabelText("Password") as HTMLInputElement).value).toBe("");
  });

  it("explains when the dashboard is not configured", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse(404, { error: "not found" }));
    render(<LoginPage onSignedIn={vi.fn()} />);

    fireEvent.change(screen.getByLabelText("Username"), { target: { value: "admin" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "x" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    expect((await screen.findByRole("alert")).textContent).toContain("DASHBOARD_USER and DASHBOARD_PASSWORD");
  });
});
