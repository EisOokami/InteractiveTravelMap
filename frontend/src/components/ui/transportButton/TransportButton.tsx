import { LucideIcon } from "lucide-react";

import { Button } from "../shadcn/button";

interface TransportButtonProps {
    id: string;
    transportMode: string;
    label: string;
    icon: LucideIcon;
    setTransportMode: (value: string) => void;
}

export default function TransportButton({
    id,
    transportMode,
    label,
    icon: Icon,
    setTransportMode,
}: Readonly<TransportButtonProps>) {
    return (
        <Button
            type="button"
            aria-pressed={transportMode === id}
            onClick={() => setTransportMode(id)}
            className={`flex flex-col justify-center items-center gap-2 p-2 md:p-4 h-full font-medium rounded-lg transition-all [&_svg]:size-5 md:[&_svg]:size-6 ${
                transportMode === id
                    ? "bg-bright-blue text-white shadow-lg scale-105 hover:bg-bright-blue cursor-default"
                    : "bg-gray-100 dark:bg-dark-mode-black text-gray-700 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-700 border border-gray-200 dark:border-gray-700"
            }`}
        >
            <Icon />
            <span className="text-sm">{label}</span>
        </Button>
    );
}
