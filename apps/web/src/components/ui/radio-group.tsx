import { useHydrated } from "@tanstack/react-router";
import { Label, Radio, RadioGroup as AriaRadioGroup } from "react-aria-components";

/** A labelled set of mutually exclusive options, disabled until the page hydrates. */
export function RadioGroup<T extends string>({
    label,
    value,
    onChange,
    options,
}: {
    label: string;
    value: T;
    onChange: (value: T) => void;
    options: ReadonlyArray<{ value: T; label: string }>;
}) {
    const hydrated = useHydrated();
    return (
        <AriaRadioGroup
            value={value}
            isDisabled={!hydrated}
            onChange={next => onChange(next as T)}
            className="flex flex-col gap-1.5"
        >
            <Label className="text-sm font-medium">{label}</Label>
            <div className="flex flex-wrap gap-4">
                {options.map(option => (
                    <Radio
                        key={option.value}
                        value={option.value}
                        className="group flex items-center gap-2 text-sm outline-none"
                    >
                        <span className="size-4 rounded-full border border-border bg-surface group-data-focus-visible:ring-2 group-data-focus-visible:ring-accent group-data-selected:border-[5px] group-data-selected:border-accent" />
                        {option.label}
                    </Radio>
                ))}
            </div>
        </AriaRadioGroup>
    );
}
