// App Store Connect's resources, as far as the server reads them, and how each maps to the port.
import type { AppleCertificate, AppleDevice, AppleProfile } from "@gotpkg/server-core";

import { z } from "zod";

/** Apple writes dates such as `2027-06-01T10:00:00.000+0000`. */
const appleDate = z.string().transform((text, context) => {
    const date = new Date(text.replace(/([+-]\d{2})(\d{2})$/, "$1:$2"));
    if (Number.isNaN(date.getTime())) {
        context.addIssue({ code: "custom", message: "Not a date" });
        return z.NEVER;
    }
    return date;
});

export const deviceResource = z
    .object({
        id: z.string(),
        attributes: z.object({ udid: z.string(), name: z.string(), status: z.string() }),
    })
    .transform(({ id, attributes }): AppleDevice => ({ id, ...attributes }));

export const bundleIdResource = z.object({
    id: z.string(),
    attributes: z.object({ identifier: z.string() }),
});

export const certificateResource = z
    .object({
        id: z.string(),
        attributes: z.object({
            serialNumber: z.string(),
            certificateType: z.string(),
            expirationDate: appleDate,
        }),
    })
    .transform(({ id, attributes }): AppleCertificate => ({
        id,
        serialNumber: attributes.serialNumber.toUpperCase(),
        certificateType: attributes.certificateType,
        expirationDate: attributes.expirationDate,
    }));

export const profileSummaryResource = z
    .object({ id: z.string(), attributes: z.object({ name: z.string() }) })
    .transform(({ id, attributes }) => ({ id, name: attributes.name }));

export const profileResource = z
    .object({
        id: z.string(),
        attributes: z.object({
            name: z.string(),
            uuid: z.string(),
            expirationDate: appleDate,
            profileContent: z.string(),
        }),
    })
    .transform(({ id, attributes }): AppleProfile => ({
        id,
        name: attributes.name,
        uuid: attributes.uuid,
        expirationDate: attributes.expirationDate,
        content: attributes.profileContent,
    }));
