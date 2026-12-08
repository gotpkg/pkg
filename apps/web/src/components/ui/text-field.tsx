import { useHydrated } from "@tanstack/react-router";
import {
    TextField as AriaTextField,
    type TextFieldProps as AriaTextFieldProps,
    FieldError,
    Input,
    Label,
    Text,
    TextArea,
} from "react-aria-components";

import { cx } from "../../styles/cva.config";

const control =
    "w-full rounded-md border border-border bg-surface px-3 py-2 text-ink outline-none placeholder:text-ink-muted data-focused:border-accent data-focused:ring-2 data-focused:ring-accent/30 data-invalid:border-danger data-disabled:opacity-50";

export type TextFieldProps = Omit<AriaTextFieldProps, "children" | "className" | "isInvalid"> & {
    label: string;
    description?: string;
    /** Messages from the form library; any message marks the field invalid. */
    errors?: readonly string[];
    multiline?: boolean;
    className?: string;
};

/**
 * A labelled React Aria text field whose errors come from the form, not the DOM. It stays
 * disabled until the page hydrates: text typed before then never reaches the form's state, so
 * submitting would send what the server rendered.
 */
export function TextField({
    label,
    description,
    errors = [],
    multiline = false,
    className,
    isDisabled,
    ...props
}: TextFieldProps) {
    const hydrated = useHydrated();
    return (
        <AriaTextField
            {...props}
            isDisabled={isDisabled || !hydrated}
            isInvalid={errors.length > 0}
            validationBehavior="aria"
            className={cx("flex flex-col gap-1.5", className)}
        >
            <Label className="text-sm font-medium text-ink">{label}</Label>
            {multiline ? (
                <TextArea className={cx(control, "min-h-48 resize-y")} />
            ) : (
                <Input className={control} />
            )}
            {description === undefined ? null : (
                <Text slot="description" className="text-sm text-ink-muted">
                    {description}
                </Text>
            )}
            <FieldError className="text-sm text-danger">{errors.join(" ")}</FieldError>
        </AriaTextField>
    );
}
