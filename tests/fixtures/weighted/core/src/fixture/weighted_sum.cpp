#include "fixture/weighted_sum.hpp"

namespace github_ci_fixture {

std::int64_t weighted_sum(std::span<const int> values) {
    std::int64_t result = 0;
    std::int64_t weight = 1;
    for (const int value : values) {
        result += weight * value;
        ++weight;
    }
    return result;
}

} // namespace github_ci_fixture
