import type { ReactNode } from "react";
import { Dialog, DialogTrigger, Heading, Modal, ModalOverlay } from "react-aria-components";

import { Button, type ButtonProps } from "./button";

/**
 * A button that asks before doing something that cannot be undone. The dialog names the
 * consequences; its confirm button runs `onConfirm` and closes it.
 */
export function ConfirmButton({
    label,
    title,
    confirmLabel,
    children,
    onConfirm,
    variant = "secondary",
    size = "sm",
    isDisabled,
}: {
    label: string;
    title: string;
    confirmLabel: string;
    children: ReactNode;
    onConfirm: () => void;
    variant?: ButtonProps["variant"];
    size?: ButtonProps["size"];
    isDisabled?: boolean;
}) {
    return (
        <DialogTrigger>
            <Button variant={variant} size={size} isDisabled={isDisabled}>
                {label}
            </Button>
            <ModalOverlay className="fixed inset-0 z-10 flex items-center justify-center bg-ink/40 p-4">
                <Modal className="w-full max-w-md rounded-lg border border-border bg-surface p-6 shadow-lg">
                    <Dialog role="alertdialog" className="flex flex-col gap-4 outline-none">
                        {({ close }) => (
                            <>
                                <Heading slot="title" className="text-lg font-semibold">
                                    {title}
                                </Heading>
                                <div className="flex flex-col gap-2 text-sm">{children}</div>
                                <div className="flex justify-end gap-2">
                                    <Button variant="secondary" onPress={close}>
                                        Cancel
                                    </Button>
                                    <Button
                                        variant="danger"
                                        onPress={() => {
                                            close();
                                            onConfirm();
                                        }}
                                    >
                                        {confirmLabel}
                                    </Button>
                                </div>
                            </>
                        )}
                    </Dialog>
                </Modal>
            </ModalOverlay>
        </DialogTrigger>
    );
}
