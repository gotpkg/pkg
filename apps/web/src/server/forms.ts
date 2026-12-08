/** A posted form's text field, or "" when it is missing or a file. */
export function textField(form: FormData, name: string): string {
    const value = form.get(name);
    return typeof value === "string" ? value : "";
}

/**
 * After a change: back to `path` as a GET (303), naming what was done in `?done=`, so reloading
 * the page does not post the form again. The page turns the name into its message.
 */
export function afterChange(path: string, done: string): Response {
    const url = new URL(path, "http://page");
    url.searchParams.set("done", done);
    return new Response(null, {
        status: 303,
        headers: { location: `${url.pathname}${url.search}` },
    });
}

/** The message for the change `?done=` names, or null for none or a name the page does not know. */
export function doneMessage(url: URL, messages: Record<string, string>): string | null {
    const done = url.searchParams.get("done");
    return done !== null && Object.hasOwn(messages, done) ? messages[done]! : null;
}
