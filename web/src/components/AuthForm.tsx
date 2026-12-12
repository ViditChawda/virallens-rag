"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { Controller, useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";

import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";

// Same rules as the API (api/src/routes/auth.ts), so most errors show before a request is sent
const schema = z.object({
  email: z.string().trim().toLowerCase().email("Enter a valid email"),
  password: z.string().min(8, "Password must be at least 8 characters"),
});
type FormValues = z.infer<typeof schema>;

export default function AuthForm({ mode }: { mode: "signup" | "login" }) {
  const router = useRouter();
  const isSignup = mode === "signup";

  const form = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: { email: "", password: "" },
  });

  async function onSubmit(values: FormValues) {
    try {
      await api(`/auth/${mode}`, { method: "POST", body: JSON.stringify(values) });
      // this page stays mounted after navigating away (cacheComponents), so clear the
      // password: it must not still be filled in when someone comes back to log in
      form.reset();
      router.push("/"); // logged in: go home
    } catch (err) {
      // Server errors (e.g. "Email already registered") show above the button
      form.setError("root", { message: (err as Error).message });
    }
  }

  const { isSubmitting, errors } = form.formState;

  return (
    <main className="flex min-h-screen items-center justify-center bg-muted p-6">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <CardTitle>{isSignup ? "Create an account" : "Log in"}</CardTitle>
          <CardDescription>
            {isSignup ? "Enter your email and choose a password." : "Welcome back. Enter your details."}
          </CardDescription>
        </CardHeader>

        <CardContent>
          <form id="auth-form" onSubmit={form.handleSubmit(onSubmit)} noValidate>
            <FieldGroup>
              <Controller
                name="email"
                control={form.control}
                render={({ field, fieldState }) => (
                  <Field data-invalid={fieldState.invalid}>
                    <FieldLabel htmlFor="email">Email</FieldLabel>
                    <Input
                      {...field}
                      id="email"
                      type="email"
                      autoComplete="email"
                      placeholder="you@example.com"
                      aria-invalid={fieldState.invalid}
                    />
                    {fieldState.invalid && <FieldError errors={[fieldState.error]} />}
                  </Field>
                )}
              />

              <Controller
                name="password"
                control={form.control}
                render={({ field, fieldState }) => (
                  <Field data-invalid={fieldState.invalid}>
                    <FieldLabel htmlFor="password">Password</FieldLabel>
                    <Input
                      {...field}
                      id="password"
                      type="password"
                      autoComplete={isSignup ? "new-password" : "current-password"}
                      placeholder="At least 8 characters"
                      aria-invalid={fieldState.invalid}
                    />
                    {fieldState.invalid && <FieldError errors={[fieldState.error]} />}
                  </Field>
                )}
              />

              {errors.root && <FieldError>{errors.root.message}</FieldError>}
            </FieldGroup>
          </form>
        </CardContent>

        <CardFooter className="flex-col gap-3">
          <Button type="submit" form="auth-form" className="w-full" disabled={isSubmitting}>
            {isSubmitting ? "Please wait..." : isSignup ? "Sign up" : "Log in"}
          </Button>
          <p className="text-center text-sm text-muted-foreground">
            {isSignup ? "Already have an account? " : "No account yet? "}
            <Link href={isSignup ? "/login" : "/signup"} className="underline underline-offset-4 hover:text-foreground">
              {isSignup ? "Log in" : "Sign up"}
            </Link>
          </p>
        </CardFooter>
      </Card>
    </main>
  );
}
