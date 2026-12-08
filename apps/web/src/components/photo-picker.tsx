import { useEffect, useRef, useState } from "react";
import { Dialog, FileTrigger, Heading, Modal, ModalOverlay } from "react-aria-components";

import { type CropChoice, cropSquare } from "../lib/crop";
import { encodeWithinLimit } from "../lib/image-encoding";
import { problemMessage } from "../lib/problems";
import { Button } from "./ui/button";
import { Notice } from "./ui/notice";
import { Slider } from "./ui/slider";

const PREVIEW_SIDE = 256;
const CENTERED: CropChoice = { zoom: 1, x: 0.5, y: 0.5 };

/**
 * Picks a photo file and crops it to a square, which it hands over as a JPEG of at most 1024 by
 * 1024 pixels and 2 MB: the store neither decodes nor resizes images.
 */
export function PhotoPicker({ label, onPick }: { label: string; onPick: (photo: Blob) => void }) {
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
            setError("This file is not a photo this browser can open. Choose another one.");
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
                <Button variant="secondary" size="sm" className="self-start">
                    {label}
                </Button>
            </FileTrigger>
            {error === null ? null : <Notice tone="danger">{error}</Notice>}
            {image === null ? null : (
                <CropDialog
                    image={image}
                    onCancel={close}
                    onDone={photo => {
                        close();
                        onPick(photo);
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
    onDone: (photo: Blob) => void;
}) {
    const [choice, setChoice] = useState(CENTERED);
    const [error, setError] = useState<string | null>(null);
    const [pending, setPending] = useState(false);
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

    async function finish() {
        setPending(true);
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
            onDone(await encodeWithinLimit(quality => toJpeg(canvas, quality)));
        } catch (failure) {
            setError(failure instanceof Error ? failure.message : problemMessage(failure));
            setPending(false);
        }
    }

    return (
        <ModalOverlay
            isOpen
            onOpenChange={isOpen => (isOpen ? undefined : onCancel())}
            className="fixed inset-0 z-10 flex items-center justify-center bg-ink/40 p-4"
        >
            <Modal className="w-full max-w-sm rounded-lg border border-border bg-surface p-6 shadow-lg">
                <Dialog className="flex flex-col gap-4 outline-none">
                    <Heading slot="title" className="text-lg font-semibold">
                        Crop your photo
                    </Heading>
                    <canvas
                        ref={preview}
                        width={PREVIEW_SIDE}
                        height={PREVIEW_SIDE}
                        aria-label="The square your photo will show"
                        className="size-64 self-center rounded-full"
                    />
                    <Slider
                        label="Zoom"
                        value={choice.zoom}
                        onChange={zoom => setChoice({ ...choice, zoom })}
                        minValue={1}
                        maxValue={4}
                        step={0.1}
                        formatOptions={{ maximumFractionDigits: 1 }}
                    />
                    <Slider
                        label="Left to right"
                        value={choice.x}
                        onChange={x => setChoice({ ...choice, x })}
                        minValue={0}
                        maxValue={1}
                        step={0.01}
                        formatOptions={{ style: "percent" }}
                    />
                    <Slider
                        label="Top to bottom"
                        value={choice.y}
                        onChange={y => setChoice({ ...choice, y })}
                        minValue={0}
                        maxValue={1}
                        step={0.01}
                        formatOptions={{ style: "percent" }}
                    />
                    {error === null ? null : <Notice tone="danger">{error}</Notice>}
                    <div className="flex justify-end gap-2">
                        <Button variant="secondary" onPress={onCancel}>
                            Cancel
                        </Button>
                        <Button isPending={pending} onPress={() => void finish()}>
                            Use photo
                        </Button>
                    </div>
                </Dialog>
            </Modal>
        </ModalOverlay>
    );
}

function toJpeg(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
    const { promise, resolve, reject } = Promise.withResolvers<Blob>();
    canvas.toBlob(
        blob =>
            blob === null ? reject(new Error("The photo could not be encoded.")) : resolve(blob),
        "image/jpeg",
        quality,
    );
    return promise;
}
