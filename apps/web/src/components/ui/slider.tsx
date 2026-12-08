import {
    Label,
    Slider as AriaSlider,
    SliderOutput,
    SliderThumb,
    SliderTrack,
} from "react-aria-components";

/** A labelled React Aria slider: arrow keys, pointer and screen readers included. */
export function Slider({
    label,
    value,
    onChange,
    minValue,
    maxValue,
    step,
    formatOptions,
}: {
    label: string;
    value: number;
    onChange: (value: number) => void;
    minValue: number;
    maxValue: number;
    step: number;
    formatOptions?: Intl.NumberFormatOptions;
}) {
    return (
        <AriaSlider
            value={value}
            onChange={onChange}
            minValue={minValue}
            maxValue={maxValue}
            step={step}
            formatOptions={formatOptions}
            className="flex flex-col gap-1"
        >
            <div className="flex justify-between text-sm">
                <Label>{label}</Label>
                <SliderOutput className="text-ink-muted" />
            </div>
            <SliderTrack className="relative h-6 w-full before:absolute before:inset-x-0 before:top-1/2 before:h-1 before:-translate-y-1/2 before:rounded-full before:bg-border">
                <SliderThumb className="top-1/2 size-5 rounded-full border border-border bg-surface shadow data-focus-visible:ring-2 data-focus-visible:ring-accent" />
            </SliderTrack>
        </AriaSlider>
    );
}
