import { useState } from "react";

import { putMyImage } from "../api/generated";
import { browserApi } from "../lib/browser-api";
import { problemMessage } from "../lib/problems";
import { PhotoPicker } from "./PhotoPicker";

/** Chooses, crops and saves the member's photo, then reloads the page to show it. */
export default function ProfilePhoto({ hasPhoto }: { hasPhoto: boolean }) {
    const [error, setError] = useState<string | null>(null);

    async function save(photo: Blob) {
        setError(null);
        const { error: failure } = await putMyImage({
            client: browserApi(),
            body: photo,
            headers: { "Content-Type": photo.type },
        });
        if (failure === undefined) {
            location.assign("/settings?done=photo-saved");
        } else {
            setError(problemMessage(failure));
        }
    }

    return (
        <div className="flex flex-col gap-2">
            <PhotoPicker
                label={hasPhoto ? "Choose a new photo" : "Add a photo"}
                onPick={photo => void save(photo)}
            />
            {error === null ? null : (
                <p className="notice notice-danger" role="alert">
                    {error}
                </p>
            )}
        </div>
    );
}
