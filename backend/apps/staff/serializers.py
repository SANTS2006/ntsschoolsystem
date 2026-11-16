from rest_framework import serializers

from apps.authorization.models import UserRole

from .models import Staff


class StaffSerializer(serializers.ModelSerializer):
    full_name = serializers.CharField(source="user.full_name", read_only=True)
    email = serializers.EmailField(source="user.email", read_only=True)
    photo = serializers.FileField(use_url=True, read_only=True)
    is_online = serializers.BooleanField(source="user.is_online", read_only=True)
    # Read-only — managed entirely through StaffViewSet.roles (services.set_user_roles), never
    # through this serializer's own update(), since "which roles this person holds" is a
    # UserRole-table concern, not a plain Staff-model field.
    roles = serializers.SerializerMethodField()
    # Write-only counterpart of `photo` above — `Staff.photo` is a read-only Python property
    # delegating to `user.photo`, so a plain `ModelSerializer.update()` can't assign through it;
    # `save()` below pops this and writes it onto the linked `User` explicitly instead.
    photo_upload = serializers.FileField(write_only=True, required=False, allow_null=True)
    department_name = serializers.CharField(source="department.name", read_only=True, default=None)

    class Meta:
        model = Staff
        fields = [
            "id", "user", "full_name", "email", "photo", "photo_upload", "is_online", "staff_id",
            "department", "department_name", "job_title", "qualification", "hire_date",
            "employment_status", "emergency_contact_name", "emergency_contact_phone", "profile_completed", "roles",
            "created_at", "updated_at",
        ]
        read_only_fields = ["id", "employment_status", "profile_completed", "created_at", "updated_at"]

    def get_roles(self, obj):
        # unscoped_objects — same reasoning as CurrentUserSerializer.get_roles: this reads
        # through a reverse relation, not the tenant-scoped queryset this view's own
        # get_queryset() already filtered, so it shouldn't depend on ambient tenant context.
        return [
            {"id": ur.role_id, "name": ur.role.name, "slug": ur.role.slug}
            for ur in UserRole.unscoped_objects.filter(user_id=obj.user_id).select_related("role")
        ]

    def validate_user(self, value):
        request = self.context["request"]
        if value.school_id != request.user.school_id:
            raise serializers.ValidationError("User must belong to your own school.")
        if hasattr(value, "staff_profile"):
            raise serializers.ValidationError("This user already has a staff profile.")
        return value

    def validate_department(self, value):
        request = self.context["request"]
        if value is not None and value.school_id != request.user.school_id:
            raise serializers.ValidationError("Department must belong to your own school.")
        return value

    def save(self, **kwargs):
        photo = self.validated_data.pop("photo_upload", None)
        instance = super().save(**kwargs)
        if photo is not None:
            instance.user.photo = photo
            instance.user.save(update_fields=["photo"])
        return instance


class MyStaffProfileSerializer(serializers.ModelSerializer):
    """A staff member completing their own staff profile (the school administrator's first-sign-in
    form). The details entered when the school was registered — name and email — are shown and the
    name can be corrected; everything else is filled in here. Employment status, roles and the
    account itself are never editable from this form."""

    first_name = serializers.CharField(source="user.first_name", max_length=150)
    last_name = serializers.CharField(source="user.last_name", max_length=150)
    email = serializers.EmailField(source="user.email", read_only=True)
    phone_number = serializers.CharField(source="user.phone_number", max_length=32)
    photo = serializers.FileField(use_url=True, read_only=True)
    photo_upload = serializers.FileField(write_only=True, required=False, allow_null=True)
    department_name = serializers.CharField(source="department.name", read_only=True, default=None)

    class Meta:
        model = Staff
        fields = [
            "id", "first_name", "last_name", "email", "phone_number", "photo", "photo_upload",
            "staff_id", "department", "department_name", "job_title", "qualification", "hire_date",
            "emergency_contact_name", "emergency_contact_phone", "profile_completed",
        ]
        read_only_fields = ["id", "profile_completed"]
        extra_kwargs = {
            "staff_id": {"required": True, "allow_blank": False},
            "job_title": {"required": True, "allow_blank": False},
            "qualification": {"required": True, "allow_blank": False},
            "hire_date": {"required": True, "allow_null": False},
            "emergency_contact_name": {"required": True, "allow_blank": False},
            "emergency_contact_phone": {"required": True, "allow_blank": False},
        }

    def validate_phone_number(self, value):
        if not value.strip():
            raise serializers.ValidationError("Enter your phone number.")
        return value.strip()

    def validate_staff_id(self, value):
        value = value.strip()
        taken = (
            Staff.unscoped_objects.filter(school_id=self.instance.school_id, staff_id__iexact=value)
            .exclude(pk=self.instance.pk)
            .select_related("user")
            .first()
        )
        if taken is not None:
            raise serializers.ValidationError(f'Staff number "{value}" already belongs to {taken.user.full_name}.')
        return value

    def validate_department(self, value):
        if value is not None and value.school_id != self.instance.school_id:
            raise serializers.ValidationError("Department must belong to your own school.")
        return value

    def update(self, instance, validated_data):
        user_data = validated_data.pop("user", {})
        photo = validated_data.pop("photo_upload", None)
        user = instance.user
        user_fields = []
        for field, value in user_data.items():
            setattr(user, field, value)
            user_fields.append(field)
        if photo is not None:
            user.photo = photo
            user_fields.append("photo")
        if user_fields:
            user.save(update_fields=user_fields)
        for field, value in validated_data.items():
            setattr(instance, field, value)
        instance.profile_completed = True
        instance.save()
        return instance
