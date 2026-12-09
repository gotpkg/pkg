/** The longest side of a profile photo the server accepts. */
export const MAX_IMAGE_SIDE = 1024;

export interface ImageSize {
    readonly width: number;
    readonly height: number;
}

export interface CropChoice {
    /** 1 shows the largest square the photo holds; 2 shows half of it, and so on. */
    readonly zoom: number;
    /** Where the square sits along each axis, from 0 (left or top edge) to 1 (right or bottom). */
    readonly x: number;
    readonly y: number;
}

export interface CropRectangle {
    /** The square's top-left corner and side in the photo's own pixels. */
    readonly sx: number;
    readonly sy: number;
    readonly side: number;
    /** The side of the uploaded square: the crop's own size, at most {@link MAX_IMAGE_SIDE}. */
    readonly output: number;
}

/** The square of `image` that `choice` selects, in whole pixels and inside the photo. */
export function cropSquare(image: ImageSize, choice: CropChoice): CropRectangle {
    const side = Math.round(Math.min(image.width, image.height) / Math.max(1, choice.zoom));
    const clamp = (value: number) => Math.min(1, Math.max(0, value));
    return {
        sx: Math.round(clamp(choice.x) * (image.width - side)),
        sy: Math.round(clamp(choice.y) * (image.height - side)),
        side,
        output: Math.min(side, MAX_IMAGE_SIDE),
    };
}
