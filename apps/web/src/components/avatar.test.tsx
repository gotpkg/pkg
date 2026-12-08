import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test } from "vitest";

import { Avatar } from "./avatar";

afterEach(cleanup);

describe("Avatar", () => {
    test("shows the member's initials without a photo", () => {
        render(<Avatar name="Noah Example" initials="NE" imageUrl={null} />);

        expect(screen.getByRole("img", { name: "Noah Example" })).toHaveTextContent("NE");
    });

    test("shows the photo when there is one", () => {
        render(<Avatar name="Noah Example" initials="NE" imageUrl="/api/members/m1/image?v=2" />);

        expect(screen.getByRole("img", { name: "Noah Example" })).toHaveAttribute(
            "src",
            "/api/members/m1/image?v=2",
        );
    });
});
