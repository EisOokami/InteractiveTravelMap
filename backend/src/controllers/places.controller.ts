import { pool } from "../db/pool.js";
import { Request, Response } from "express";
import { IPlace } from "../types/interfaces.js";
import { ZodError } from "zod";
import { getPlacesSchema } from "../validation/validation.js";

const fromJson = <T>(value: T | string): T =>
    typeof value === "string" ? (JSON.parse(value) as T) : value;

export const getPlaces = async (req: Request, res: Response) => {
    try {
        const validateData = getPlacesSchema.parse(req.query);

        const {
            name,
            category,
            location,
            minPrice,
            maxPrice,
            sort,
            parking,
            pet_friendly,
            wheelchair_access,
            wifi,
            limit,
        } = validateData;

        if (
            minPrice !== undefined &&
            maxPrice !== undefined &&
            maxPrice < minPrice
        ) {
            return res.status(400).json({
                status: "error",
                message: "maxPrice must be greater than or equal to minPrice",
            });
        }

        const whereClauses: string[] = [];
        const params: (string | number)[] = [];

        if (name && String(name).trim() !== "") {
            whereClauses.push("LOWER(p.name) LIKE ?");
            params.push(`%${String(name).toLowerCase()}%`);
        }

        if (category && String(category) !== "all") {
            whereClauses.push("p.category = ?");
            params.push(String(category));
        }

        if (location && String(location) !== "all") {
            whereClauses.push("p.location = ?");
            params.push(String(location));
        }

        if (minPrice !== undefined) {
            params.push(minPrice);
            whereClauses.push("p.price >= ?");
        }

        if (maxPrice !== undefined) {
            params.push(maxPrice);
            whereClauses.push("p.price <= ?");
        }

        if (parking !== undefined) {
            whereClauses.push("f.parking = ?");
            params.push(parking ? 1 : 0);
        }

        if (pet_friendly !== undefined) {
            whereClauses.push("f.pet_friendly = ?");
            params.push(pet_friendly ? 1 : 0);
        }

        if (wheelchair_access !== undefined) {
            whereClauses.push("f.wheelchair_access = ?");
            params.push(wheelchair_access ? 1 : 0);
        }

        if (wifi !== undefined) {
            whereClauses.push("f.wifi = ?");
            params.push(wifi ? 1 : 0);
        }

        const sortMap: Record<string, string> = {
            price_asc: "p.price ASC",
            price_desc: "p.price DESC",
            rating_desc: "p.rating DESC",
            name_asc: "p.name ASC",
            name_desc: "p.name DESC",
        };

        const orderBy = sort && sortMap[sort] ? sortMap[sort] : undefined;

        const whereSql = whereClauses.length
            ? `WHERE ${whereClauses.join(" AND ")}`
            : "";
        const orderSql = orderBy ? `ORDER BY ${orderBy}` : "";

        const safeLimit = limit ? Math.min(limit, 500) : 100;
        params.push(safeLimit);

        const [places] = await pool.execute<IPlace[]>(
            `
                SELECT 
                    p.*,
                    JSON_OBJECT(
                        'parking', f.parking,
                        'pet_friendly', f.pet_friendly,
                        'wheelchair_access', f.wheelchair_access,
                        'wifi', f.wifi
                    ) AS facilities,
                    JSON_OBJECTAGG(wh.day, wh.hours) AS working_hours 
                FROM places p
                JOIN facilities f ON f.place_id = p.id 
                JOIN working_hours wh ON wh.place_id = p.id
                ${whereSql}
                GROUP BY p.id
                ${orderSql}
                LIMIT ?
            `,
            params,
        );

        const rows = places.map((place) => {
            const facilities =
                typeof place.facilities === "string"
                    ? JSON.parse(place.facilities)
                    : place.facilities;

            return {
                ...place,
                facilities: {
                    parking: !!facilities.parking,
                    pet_friendly: !!facilities.pet_friendly,
                    wheelchair_access: !!facilities.wheelchair_access,
                    wifi: !!facilities.wifi,
                },
                price: +place.price,
                working_hours: fromJson(place.working_hours),
            };
        });

        res.status(200).json(rows);
    } catch (error) {
        if (error instanceof ZodError) {
            res.status(400).json({
                status: "error",
                message: "Invalid data",
                details: error.issues.map((issue) => ({
                    field: issue.path[0],
                    message: issue.message,
                })),
            });

            return;
        }

        req.log.error(
            {
                err: error,
                event: "place.get_places_failed",
                operation: "getPlaces",
            },
            "Operation failed",
        );

        res.status(500).json({ status: "error", message: "Database error" });
    }
};

export const getPlaceById = async (req: Request, res: Response) => {
    try {
        const { id } = req.params;

        const [places] = await pool.execute<IPlace[]>(
            `
                SELECT 
                    p.*,
                    JSON_OBJECT(
                        'parking', f.parking,
                        'pet_friendly', f.pet_friendly,
                        'wheelchair_access', f.wheelchair_access,
                        'wifi', f.wifi
                    ) AS facilities,
                    JSON_OBJECTAGG(wh.day, wh.hours) AS working_hours 
                FROM places p
                JOIN facilities f ON f.place_id = p.id 
                JOIN working_hours wh ON wh.place_id = p.id
                WHERE p.id = ?
                GROUP BY p.id
            `,
            [id],
        );

        const rows = places.map((place) => {
            const facilities =
                typeof place.facilities === "string"
                    ? JSON.parse(place.facilities)
                    : place.facilities;

            return {
                ...place,
                facilities: {
                    parking: !!facilities.parking,
                    pet_friendly: !!facilities.pet_friendly,
                    wheelchair_access: !!facilities.wheelchair_access,
                    wifi: !!facilities.wifi,
                },
                price: +place.price,
                working_hours: fromJson(place.working_hours),
            };
        });

        res.status(200).json(rows[0] || {});
    } catch (error) {
        if (error instanceof ZodError) {
            res.status(400).json({
                status: "error",
                message: "Invalid data",
                details: error.issues.map((issue) => ({
                    field: issue.path[0],
                    message: issue.message,
                })),
            });

            return;
        }

        req.log.error(
            {
                err: error,
                event: "place.get_place_by_id_failed",
                operation: "getPlaceById",
            },
            "Operation failed",
        );

        res.status(500).json({ status: "error", message: "Database error" });
    }
};
