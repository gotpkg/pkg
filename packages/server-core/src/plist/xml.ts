import { base64ToBytes } from "../encoding";
import { maxPlistDepth, PlistError, type PlistValue } from "./value";

interface Tag {
    readonly name: string;
    readonly closing: boolean;
    readonly selfClosing: boolean;
}

const entities: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };

/** Reads the XML property list format: the plist DTD's elements, comments and CDATA. */
export function parseXmlPlist(source: string): PlistValue {
    const reader = new XmlReader(source);
    const root = reader.readTag();
    if (root.name !== "plist" || root.closing) throw new PlistError("Expected a <plist> element.");
    const value = readValue(reader, reader.readTag(), 0);
    reader.expectClosing("plist");
    reader.expectEnd();
    return value;
}

function readValue(reader: XmlReader, tag: Tag, depth: number): PlistValue {
    if (tag.closing) throw new PlistError(`Unexpected </${tag.name}>.`);
    if (depth > maxPlistDepth) throw new PlistError("The plist is nested too deeply.");
    switch (tag.name) {
        case "dict":
            return tag.selfClosing ? new Map() : readDict(reader, depth);
        case "array":
            return tag.selfClosing ? [] : readArray(reader, depth);
        case "true":
        case "false":
            if (!tag.selfClosing) reader.expectClosing(tag.name);
            return tag.name === "true";
        default:
            return readScalar(tag.name, tag.selfClosing ? "" : reader.readText(tag.name));
    }
}

function readDict(reader: XmlReader, depth: number): PlistValue {
    const dict = new Map<string, PlistValue>();
    for (
        let tag = reader.readTag();
        !(tag.closing && tag.name === "dict");
        tag = reader.readTag()
    ) {
        if (tag.name !== "key" || tag.closing) throw new PlistError("Expected a <key> in <dict>.");
        const key = tag.selfClosing ? "" : reader.readText("key");
        dict.set(key, readValue(reader, reader.readTag(), depth + 1));
    }
    return dict;
}

function readArray(reader: XmlReader, depth: number): PlistValue {
    const items: PlistValue[] = [];
    for (
        let tag = reader.readTag();
        !(tag.closing && tag.name === "array");
        tag = reader.readTag()
    ) {
        items.push(readValue(reader, tag, depth + 1));
    }
    return items;
}

function readScalar(name: string, text: string): PlistValue {
    switch (name) {
        case "string":
            return text;
        case "integer":
            if (!/^\s*[+-]?\d+\s*$/.test(text)) throw new PlistError("Invalid <integer>.");
            return Number(text);
        case "real": {
            const real = Number(text);
            if (text.trim() === "" || Number.isNaN(real)) throw new PlistError("Invalid <real>.");
            return real;
        }
        case "date": {
            const date = new Date(text.trim());
            if (!/^\d{4}-\d{2}-\d{2}T/.test(text.trim()) || Number.isNaN(date.getTime())) {
                throw new PlistError("Invalid <date>.");
            }
            return date;
        }
        case "data": {
            const bytes = base64ToBytes(text.replace(/\s+/g, ""));
            if (!bytes) throw new PlistError("Invalid <data>.");
            return bytes;
        }
        default:
            throw new PlistError(`Unknown plist element <${name}>.`);
    }
}

class XmlReader {
    private position = 0;

    constructor(private readonly source: string) {}

    readTag(): Tag {
        this.skipMarkup();
        if (this.source[this.position] !== "<") throw new PlistError("Expected an element.");
        const end = this.source.indexOf(">", this.position);
        if (end < 0) throw new PlistError("Unterminated element.");
        const inner = this.source.slice(this.position + 1, end);
        this.position = end + 1;
        const match = /^(\/?)([A-Za-z]+)(\s[^<]*?)?(\/?)$/.exec(inner.trim());
        if (!match) throw new PlistError("Malformed element.");
        return { name: match[2] ?? "", closing: match[1] === "/", selfClosing: match[4] === "/" };
    }

    expectClosing(name: string): void {
        const tag = this.readTag();
        if (!tag.closing || tag.name !== name) throw new PlistError(`Expected </${name}>.`);
    }

    expectEnd(): void {
        this.skipMarkup();
        if (this.position < this.source.length) throw new PlistError("Content after </plist>.");
    }

    /** Character data up to `</name>`, with entities and CDATA sections resolved. */
    readText(name: string): string {
        let text = "";
        for (;;) {
            if (this.source.startsWith("<![CDATA[", this.position)) {
                const end = this.source.indexOf("]]>", this.position);
                if (end < 0) throw new PlistError("Unterminated CDATA section.");
                text += this.source.slice(this.position + 9, end);
                this.position = end + 3;
                continue;
            }
            const next = this.source.indexOf("<", this.position);
            if (next < 0) throw new PlistError(`Unterminated <${name}>.`);
            text += decodeEntities(this.source.slice(this.position, next));
            this.position = next;
            if (this.source.startsWith("<![CDATA[", next)) continue;
            this.expectClosing(name);
            return text;
        }
    }

    /** Skips whitespace, comments, processing instructions and the document type. */
    private skipMarkup(): void {
        for (;;) {
            while (/\s/.test(this.source[this.position] ?? "")) this.position++;
            const terminator = this.source.startsWith("<!--", this.position)
                ? "-->"
                : this.source.startsWith("<?", this.position)
                  ? "?>"
                  : this.source.startsWith("<!DOCTYPE", this.position)
                    ? ">"
                    : null;
            if (!terminator) return;
            const end = this.source.indexOf(terminator, this.position);
            if (end < 0) throw new PlistError("Unterminated markup.");
            this.position = end + terminator.length;
        }
    }
}

function decodeEntities(text: string): string {
    return text.replace(/&([^;]*);?/g, (match, name: string) => {
        if (!match.endsWith(";")) throw new PlistError("Unterminated entity.");
        const codePoint = /^#x[0-9a-f]+$/i.test(name)
            ? Number.parseInt(name.slice(2), 16)
            : /^#\d+$/.test(name)
              ? Number.parseInt(name.slice(1), 10)
              : null;
        if (codePoint !== null && codePoint <= 0x10ffff) return String.fromCodePoint(codePoint);
        if (!Object.hasOwn(entities, name)) throw new PlistError(`Unknown entity &${name};.`);
        return entities[name] ?? "";
    });
}
