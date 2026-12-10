import { z } from 'zod';
import { paginationQuerySchema, queryBoolean } from './common.js';
import { passwordSchema } from './auth.js';
import { ROLES, type Role } from './enums.js';

export const createUserSchema = z.object({
  email: z.email('Enter a valid email address').trim().toLowerCase(),
  fullName: z.string().trim().min(1, 'Required').max(120),
  role: z.enum(ROLES),
  password: passwordSchema,
  plantIds: z.array(z.uuid()).max(500).default([]),
});
export type CreateUserInput = z.infer<typeof createUserSchema>;

export const updateUserSchema = z
  .object({
    fullName: z.string().trim().min(1, 'Required').max(120),
    role: z.enum(ROLES),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Provide at least one field');
export type UpdateUserInput = z.infer<typeof updateUserSchema>;

export const setUserPlantsSchema = z.object({
  plantIds: z.array(z.uuid()).max(500),
});
export type SetUserPlantsInput = z.infer<typeof setUserPlantsSchema>;

export const resetUserPasswordSchema = z.object({ password: passwordSchema });
export type ResetUserPasswordInput = z.infer<typeof resetUserPasswordSchema>;

export const USER_SORT_FIELDS = ['email', 'fullName', 'createdAt', 'lastLoginAt'] as const;
export const listUsersQuerySchema = paginationQuerySchema.extend({
  role: z.enum(ROLES).optional(),
  isActive: queryBoolean.optional(),
  sortBy: z.enum(USER_SORT_FIELDS).default('email'),
});
export type ListUsersQuery = z.infer<typeof listUsersQuerySchema>;

export interface UserDto {
  id: string;
  email: string;
  fullName: string;
  role: Role;
  isActive: boolean;
  lastLoginAt: string | null;
  createdAt: string;
  updatedAt: string;
  plants: { id: string; code: string; name: string }[];
}
