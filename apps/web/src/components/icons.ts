import arrowRight from "../assets/icons/Primaries-ArrowRight.svg?url";
import chevronRight from "../assets/icons/Primaries-ChevronRight.svg?url";
import link from "../assets/icons/Primaries-Link.svg?url";
import packageIcon from "../assets/icons/Primaries-Package.svg?url";

/** The Primaries icons the server's pages use, copied unchanged from site/app/assets/icons/. */
export const iconUrls = {
    "arrow-right": arrowRight,
    "chevron-right": chevronRight,
    link,
    package: packageIcon,
};

export type IconName = keyof typeof iconUrls;
