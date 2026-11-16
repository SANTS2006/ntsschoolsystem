import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { LogOut, Save } from "lucide-react";
import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { useNavigate } from "react-router-dom";
import { z } from "zod";

import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/Card";
import { Input } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";
import { FullPageSpinner } from "@/components/ui/Spinner";
import { useToast } from "@/components/ui/toastContext";
import { useDepartmentList } from "@/features/academics/useAcademicsCrud";
import { CURRENT_USER_QUERY_KEY, useHasPermission } from "@/features/auth/useAuth";
import { useSignOut } from "@/features/auth/useSignOut";
import type { ApiError } from "@/lib/api-client";
import { applyFieldErrors, generalErrorMessage } from "@/lib/formErrors";

import { getMyStaffProfile, saveMyStaffProfile, type MyStaffProfile } from "./api";

const MAX_PHOTO_SIZE_BYTES = 5 * 1024 * 1024;
const required = (label: string) => z.string().trim().min(1, `Enter your ${label}.`);

const schema = z.object({
  first_name: required("first name"),
  last_name: required("last name"),
  phone_number: required("phone number"),
  staff_id: required("staff number"),
  department: z.string(),
  job_title: required("job title"),
  qualification: required("highest qualification"),
  hire_date: z.string().min(1, "Enter the date you started."),
  emergency_contact_name: required("emergency contact's name"),
  emergency_contact_phone: required("emergency contact's phone number"),
});
type FormValues = z.infer<typeof schema>;
const FIELD_KEYS = new Set(Object.keys(schema.shape));

function toValues(profile: MyStaffProfile): FormValues {
  return {
    first_name: profile.first_name,
    last_name: profile.last_name,
    phone_number: profile.phone_number,
    staff_id: profile.staff_id,
    department: profile.department ?? "",
    job_title: profile.job_title,
    qualification: profile.qualification,
    hire_date: profile.hire_date ?? "",
    emergency_contact_name: profile.emergency_contact_name,
    emergency_contact_phone: profile.emergency_contact_phone,
  };
}

/** Shown once, after the school administrator's first sign-in and password change: their staff record
 * was created when the school was registered, with only the name and email the platform entered. They
 * fill in the rest here before using the app, which makes them a full member of the school's staff. */
export function CompleteStaffProfilePage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const signOut = useSignOut();
  const canSeeDepartments = useHasPermission("academics.view");

  const profile = useQuery<MyStaffProfile, ApiError>({ queryKey: ["staff", "my-profile"], queryFn: getMyStaffProfile });
  const { data: departments } = useDepartmentList({ page_size: 100 });
  const [generalError, setGeneralError] = useState<string | null>(null);
  const [photo, setPhoto] = useState<File | null>(null);
  const [photoError, setPhotoError] = useState<string | undefined>();

  const {
    register,
    handleSubmit,
    reset,
    setError,
    formState: { errors },
  } = useForm<FormValues>({ resolver: zodResolver(schema) });

  useEffect(() => {
    if (profile.data) reset(toValues(profile.data));
  }, [profile.data, reset]);

  const save = useMutation<MyStaffProfile, ApiError, FormValues>({
    mutationFn: (values) => saveMyStaffProfile({ ...values, photo }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: CURRENT_USER_QUERY_KEY });
      queryClient.invalidateQueries({ queryKey: ["staff"] });
      showToast({ title: "Staff profile saved", description: "Welcome aboard — you're now listed with the school's staff." });
      navigate("/dashboard", { replace: true });
    },
    onError: (err) => {
      applyFieldErrors(err, setError, FIELD_KEYS);
      // Always show the full message too, so problems on fields this form doesn't show (or the photo)
      // are never silently swallowed.
      setGeneralError(generalErrorMessage(err));
    },
  });

  const onSubmit = (values: FormValues) => {
    setGeneralError(null);
    save.mutate(values);
  };

  const onPhotoChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0] ?? null;
    if (file && file.size > MAX_PHOTO_SIZE_BYTES) {
      setPhotoError("The photo is larger than 5MB. Choose a smaller image.");
      setPhoto(null);
      e.target.value = "";
      return;
    }
    setPhotoError(undefined);
    setPhoto(file);
  };

  if (profile.isLoading) return <FullPageSpinner />;

  return (
    <div className="w-full max-w-2xl">
      <Card>
        <CardHeader>
          <CardTitle>Complete your staff profile</CardTitle>
          <p className="mt-1 text-sm text-[var(--color-text-muted)]">
            As the school administrator you're also one of the school's staff. Your name and email were entered when
            the school was registered — please check them and fill in the rest to continue.
          </p>
        </CardHeader>
        <CardContent>
          {profile.isError && (
            <Alert tone="danger" className="mb-4">
              Could not load your staff profile: {profile.error.message}
            </Alert>
          )}
          {generalError && (
            <Alert tone="danger" className="mb-4">
              {generalError}
            </Alert>
          )}
          {profile.data && (
            <form onSubmit={handleSubmit(onSubmit)} noValidate className="flex flex-col gap-4">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <Input label="First name" error={errors.first_name?.message} {...register("first_name")} />
                <Input label="Last name" error={errors.last_name?.message} {...register("last_name")} />
                <Input label="Email" value={profile.data.email} disabled hint="Set when the school was registered." readOnly />
                <Input label="Phone number" type="tel" error={errors.phone_number?.message} {...register("phone_number")} />
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <Input label="Staff number" placeholder="e.g. ADM-001" error={errors.staff_id?.message} {...register("staff_id")} />
                <Input label="Job title" error={errors.job_title?.message} {...register("job_title")} />
                <Input
                  label="Highest qualification"
                  placeholder="e.g. MEd Educational Leadership"
                  error={errors.qualification?.message}
                  {...register("qualification")}
                />
                <Input label="Start date" type="date" error={errors.hire_date?.message} {...register("hire_date")} />
                {canSeeDepartments && (
                  <Select label="Department (optional)" error={errors.department?.message} {...register("department")}>
                    <option value="">Not set</option>
                    {departments?.results.map((dept) => (
                      <option key={dept.id} value={dept.id}>
                        {dept.name}
                      </option>
                    ))}
                  </Select>
                )}
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <Input
                  label="Emergency contact name"
                  error={errors.emergency_contact_name?.message}
                  {...register("emergency_contact_name")}
                />
                <Input
                  label="Emergency contact phone"
                  type="tel"
                  error={errors.emergency_contact_phone?.message}
                  {...register("emergency_contact_phone")}
                />
              </div>

              <Input
                label="Photo (optional)"
                type="file"
                accept="image/jpeg,image/png,image/gif,image/webp"
                onChange={onPhotoChange}
                error={photoError}
                hint="JPG, PNG, GIF or WEBP, up to 5MB."
              />

              <div className="mt-2 flex flex-wrap justify-between gap-3">
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => void signOut({ message: "Signing you out…" })}
                >
                  <LogOut className="size-4" aria-hidden="true" />
                  Sign out
                </Button>
                <Button type="submit" isLoading={save.isPending}>
                  {!save.isPending && <Save className="size-4" aria-hidden="true" />}
                  Save and continue
                </Button>
              </div>
            </form>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
