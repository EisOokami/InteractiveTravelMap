import http from "k6/http";
import { check } from "k6";

export const options = {
    stages: [
        { duration: "10s", target: 10 },
        { duration: "15s", target: 150 },
        { duration: "20s", target: 10 },
        { duration: "10s", target: 0 },
    ],
    thresholds: {
        http_req_failed: ["rate<0.10"],
    },
};

const BASE_URL = __ENV.TARGET_URL || "http://127.0.0.1:3002";

export default function () {
    const response = http.get(`${BASE_URL}/places?limit=20`);

    check(response, { "not 5xx": (res) => res.status < 500 });
}
