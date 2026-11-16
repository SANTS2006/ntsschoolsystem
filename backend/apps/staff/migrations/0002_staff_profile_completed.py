from django.db import migrations, models


def add_school_administrators_as_staff(apps, schema_editor):
    """Every school administrator created when their school was registered becomes a staff member of
    that school. They get a staff record with what is already known (their account) and are asked to
    fill in the rest the next time they sign in (profile_completed=False)."""
    Staff = apps.get_model("staff", "Staff")
    UserRole = apps.get_model("authorization", "UserRole")

    rows = (
        UserRole._base_manager.filter(role__slug="school-administrator", user__school__isnull=False)
        .select_related("user")
        .order_by("assigned_at")
    )
    seen = set()
    for user_role in rows:
        user = user_role.user
        if user.pk in seen:
            continue
        seen.add(user.pk)
        if Staff._base_manager.filter(user_id=user.pk).exists():
            continue
        Staff._base_manager.create(
            school_id=user.school_id,
            user_id=user.pk,
            job_title="School Administrator",
            profile_completed=False,
        )


class Migration(migrations.Migration):
    dependencies = [
        ("staff", "0001_initial"),
        ("authorization", "0005_medical_librarian_no_timetable"),
    ]

    operations = [
        migrations.AddField(
            model_name="staff",
            name="profile_completed",
            field=models.BooleanField(default=True),
        ),
        migrations.RunPython(add_school_administrators_as_staff, migrations.RunPython.noop),
    ]
