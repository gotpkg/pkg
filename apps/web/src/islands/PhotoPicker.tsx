import { useActionState, useEffect, useRef, useState } from "react";
import {
    Button,
    Dialog,
    FileTrigger,
    Heading,
    Label,
    Modal,
    ModalOverlay,
    Slider,
    SliderOutput,
    SliderThumb,
    SliderTrack,
} from "react-aria-components";

import { type CropChoice, cropSquare } from "../lib/crop";
import { encodeWithinLimit } from "../lib/image-encoding";
import { problemMessage } from "../lib/problems";
import { useHydrated } from "./use-hydrated";

const PREVIEW_SIDE = 256;
const CENTERED: CropChoice = { zoom: 1, x: 0.5, y: 0.5 };

/**
 * Picks a photo file and crops it to a square, which it hands over as a JPEG of at most 1024 by
 * 1024 pixels and 2 MB: the server neither decodes nor resizes images. The crop dialog stays open
 * until `onPick` settles, so saving the photo shows as part of choosing it.
 */
export function PhotoPicker({
    label,
    onPick,
}: {
    label: string;
    onPick: (photo: Blob) => void | Promise<void>;
}) {
    const hydrated = useHydrated();
    const [image, setImage] = useState<HTMLImageElement | null>(null);
    const [error, setError] = useState<string | null>(null);

    async function open(file: File) {
        setError(null);
        const url = URL.createObjectURL(file);
        try {
            const loaded = new Image();
            loaded.src = url;
            await loaded.decode();
            setImage(loaded);
        } catch {
            URL.revokeObjectURL(url);
            setError("This file isn’t a photo this browser can open. Choose another one.");
        }
    }

    function close() {
        if (image !== null) {
            URL.revokeObjectURL(image.src);
        }
        setImage(null);
    }

    return (
        <div className="flex flex-col gap-2">
            <FileTrigger
                acceptedFileTypes={["image/*"]}
                onSelect={files => {
                    const file = files?.[0];
                    if (file !== undefined) {
                        void open(file);
                    }
                }}
            >
                <Button className="button button-secondary self-start" isDisabled={!hydrated}>
                    {label}
                </Button>
            </FileTrigger>
            {error === null ? null : (
                <p className="notice notice-danger" role="alert">
                    {error}
                </p>
            )}
            {image === null ? null : (
                <CropDialog
                    image={image}
                    onCancel={close}
                    onDone={async photo => {
                        await onPick(photo);
                        close();
                    }}
                />
            )}
        </div>
    );
}

function CropDialog({
    image,
    onCancel,
    onDone,
}: {
    image: HTMLImageElement;
    onCancel: () => void;
    onDone: (photo: Blob) => Promise<void>;
}) {
    const [choice, setChoice] = useState(CENTERED);
    const preview = useRef<HTMLCanvasElement>(null);
    const size = { width: image.naturalWidth, height: image.naturalHeight };

    useEffect(() => {
        const crop = cropSquare(size, choice);
        preview.current
            ?.getContext("2d")
            ?.drawImage(
                image,
                crop.sx,
                crop.sy,
                crop.side,
                crop.side,
                0,
                0,
                PREVIEW_SIDE,
                PREVIEW_SIDE,
            );
    });

    const [error, savePhoto, pending] = useActionState(async (): Promise<string | null> => {
        try {
            const crop = cropSquare(size, choice);
            const canvas = document.createElement("canvas");
            canvas.width = crop.output;
            canvas.height = crop.output;
            canvas
                .getContext("2d")
                ?.drawImage(
                    image,
                    crop.sx,
                    crop.sy,
                    crop.side,
                    crop.side,
                    0,
                    0,
                    crop.output,
                    crop.output,
                );
            await onDone(await encodeWithinLimit(quality => toJpeg(canvas, quality)));
            return null;
        } catch (failure) {
            return failure instanceof Error ? failure.message : problemMessage(failure);
        }
    }, null);

    return (
        <ModalOverlay
            className="fixed inset-0 z-10 flex items-center justify-center bg-[rgb(22_22_25/0.45)] p-4"
            isOpen
            onOpenChange={isOpen => (isOpen ? undefined : onCancel())}
        >
            <Modal className="w-full max-w-sm">
                <Dialog className="confirm-panel outline-none">
                    <form action={savePhoto} className="flex flex-col gap-4">
                        <Heading className="section-title" slot="title">
                            Crop your photo
                        </Heading>
                        <canvas
                            aria-label="The square your photo will show"
                            className="size-48 self-center rounded-full"
                            height={PREVIEW_SIDE}
                            ref={preview}
                            width={PREVIEW_SIDE}
                        />
                        <CropSlider
                            formatOptions={{ maximumFractionDigits: 1 }}
                            label="Zoom"
                            maxValue={4}
                            minValue={1}
                            onChange={zoom => setChoice({ ...choice, zoom })}
                            step={0.1}
                            value={choice.zoom}
                        />
                        <CropSlider
                            formatOptions={{ style: "percent" }}
                            label="Left to right"
                            maxValue={1}
                            minValue={0}
                            onChange={x => setChoice({ ...choice, x })}
                            step={0.01}
                            value={choice.x}
                        />
                        <CropSlider
                            formatOptions={{ style: "percent" }}
                            label="Top to bottom"
                            maxValue={1}
                            minValue={0}
                            onChange={y => setChoice({ ...choice, y })}
                            step={0.01}
                            value={choice.y}
                        />
                        {error === null ? null : (
                            <p className="notice notice-danger" role="alert">
                                {error}
                            </p>
                        )}
                        <div className="flex justify-end gap-3">
                            <Button
                                className="button button-secondary"
                                isDisabled={pending}
                                slot="close"
                            >
                                Cancel
                            </Button>
                            <button
                                className="button button-primary"
                                disabled={pending}
                                type="submit"
                            >
                                {pending ? "Saving…" : "Use photo"}
                            </button>
                        </div>
                    </form>
                </Dialog>
            </Modal>
        </ModalOverlay>
    );
}

/** A labelled React Aria slider: arrow keys, pointer and screen readers included. */
function CropSlider({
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
    formatOptions: Intl.NumberFormatOptions;
}) {
    return (
        <Slider
            className="flex flex-col gap-1"
            formatOptions={formatOptions}
            maxValue={maxValue}
            minValue={minValue}
            onChange={onChange}
            step={step}
            value={value}
        >
            <div className="small flex justify-between">
                <Label className="field-label">{label}</Label>
                <SliderOutput className="muted" />
            </div>
            <SliderTrack className="crop-track">
                <SliderThumb className="crop-thumb" />
            </SliderTrack>
        </Slider>
    );
}

function toJpeg(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
    const { promise, resolve, reject } = Promise.withResolvers<Blob>();
    canvas.toBlob(
        blob =>
            blob === null ? reject(new Error("The photo couldn’t be encoded.")) : resolve(blob),
        "image/jpeg",
        quality,
    );
    return promise;
}
